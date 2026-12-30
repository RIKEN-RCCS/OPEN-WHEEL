#!/usr/bin/env node
/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Agent relay, WHEEL-server side.
 *
 * Exposes a per-session UNIX socket that speaks the ssh-agent protocol. ssh (or WHEEL's
 * ssh-client-wrapper) uses it as SSH_AUTH_SOCK. Each allowed request is forwarded over an
 * authenticated WebSocket to relay_client.mjs on the user's PC, which asks the user's
 * real ssh-agent. The private key and its passphrase never reach this process.
 *
 * Only REQUEST_IDENTITIES (11) and SIGN_REQUEST (13) are forwarded; everything else
 * (add/remove identity, lock/unlock, extensions) is answered with FAILURE locally.
 *
 * The PC side is either relay_client.mjs (token in the Authorization header) or the
 * browser signer page served at /signer/ (browser/index.html). Browsers cannot set
 * headers on a WebSocket, so the page offers the token as a second subprotocol
 * "bearer.<token>" next to "wheel-agent-relay.v1"; only the latter is echoed back.
 * A browser upgrade must come from the relay's own origin (or one given with
 * --allow-origin), so other web pages cannot even try tokens.
 *
 * Embedded use (WHEEL): startRelayServer({ server, basePath, origins, ... }) attaches the
 * WebSocket to an existing http(s) server and returns handleRequest(req, res) for the
 * signer page, so both live under the host application's own origin
 * (see ../mount.js).
 *
 * A page that no longer answers is dropped (liveness.mjs): it is reported as not connected, its
 * waiting requests fail and a new page can connect. A page that reconnects by itself says so
 * (subprotocol RESUME_PROTO) and never replaces another one.
 *
 * CLI:  node server/app/agent_relay/core/relay_server.mjs [--host 127.0.0.1] [--port 0] [--ttl 3600]
 *                                             [--base-dir DIR] [--log FILE]
 *                                             [--allow-origin http://HOST:PORT[,...]]
 *                                             [--ping 10]   (seconds, see liveness.mjs)
 * prints one JSON line {socket, dir, url, signer_url, token_file, expires_at, pid}; the
 * bearer token is written to token_file (0600), never to stdout or argv.
 */
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  ALLOWED,
  FAILURE_FRAME,
  FrameParser,
  MAX_FRAME,
  SSH_AGENTC_SIGN_REQUEST,
  describeSign,
  frameType,
  identityCount,
  typeName,
  unwrap,
  wrap,
} from "./protocol.mjs";
import { DEFAULT_PING_MS, watchPage } from "./liveness.mjs";

const WS_PATH = "/agent-relay";
export const SUBPROTOCOL = "wheel-agent-relay.v1";
/** WebSocket close code for a page that a newer page of the same person replaced (takeover) */
export const REPLACED_CODE = 4002;
/** offered by a page that reconnects by itself, without a person asking for it */
export const RESUME_PROTO = "wheel-agent-relay.resume";
const BEARER_PROTO = "bearer.";
const BROWSER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "browser");
const JS = "text/javascript; charset=utf-8";
/** the only files served under /signer/ (fixed map: no listing, no path joining) */
const STATIC = new Map([
  ["/signer/", [path.join(BROWSER_DIR, "index.html"), "text/html; charset=utf-8"]],
  ["/signer/signer.mjs", [path.join(BROWSER_DIR, "signer.mjs"), JS]],
  ["/signer/app.mjs", [path.join(BROWSER_DIR, "app.mjs"), JS]],
  ["/signer/keyfile.mjs", [path.join(BROWSER_DIR, "keyfile.mjs"), JS]],
  ["/signer/keyfile_ui.mjs", [path.join(BROWSER_DIR, "keyfile_ui.mjs"), JS]],
  ["/signer/bcrypt_pbkdf.mjs", [path.join(BROWSER_DIR, "bcrypt_pbkdf.mjs"), JS]],
  ["/signer/style.css", [path.join(BROWSER_DIR, "style.css"), "text/css; charset=utf-8"]],
  ["/signer/sshwire.mjs", [path.join(BROWSER_DIR, "..", "sshwire.mjs"), JS]],
]);

/**
 * the subprotocols a client offers
 * @param req
 */
function offeredProtocols(req) {
  return (req.headers["sec-websocket-protocol"] || "").split(",").map((p) => {
    return p.trim();
  });
}

/**
 * the presented token: "Authorization: Bearer X" (CLI client) or subprotocol "bearer.X" (browser)
 * @param req
 */
export function presentedToken(req) {
  const m = /^Bearer (\S+)$/.exec(req.headers.authorization || "");
  if (m) {
    return m[1];
  }
  const b = offeredProtocols(req).find((p) => {
    return p.startsWith(BEARER_PROTO);
  });
  return b ? b.slice(BEARER_PROTO.length) : null;
}

/**
 *
 * @param expected
 * @param presented
 */
export function tokenMatches(expected, presented) {
  if (!presented || !expected) {
    return false;
  }
  // hash both sides so lengths match and the compare is constant-time
  const a = crypto.createHash("sha256").update(expected).digest();
  const b = crypto.createHash("sha256").update(presented).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 *
 */
function defaultBaseDir() {
  // UNIX socket paths are limited to ~108 bytes; prefer the short per-user runtime dir
  const xdg = process.env.XDG_RUNTIME_DIR;
  return xdg && fs.existsSync(xdg) ? xdg : os.tmpdir();
}

/**
 * "/", "/wheel", "/wheel/" -> "" or "/wheel"
 * @param b
 */
function normalizeBase(b) {
  return (b || "").replace(/\/+$/, "");
}

/**
 * Start a relay session.
 * @param {object} o
 * @param {string} [o.host] WebSocket bind address (own server only)
 * @param {number} [o.port]           WebSocket port (0 = any free port; own server only)
 * @param {object} [o.server]           an EXISTING http(s) server to attach to instead of
 *                                      listening (e.g. WHEEL's): only upgrades for the relay
 *                                      path are touched, others are left to their owners
 *                                      (Socket.IO); static files via the returned handleRequest
 * @param {string} [o.basePath]      URL prefix of /agent-relay and /signer/ (WHEEL's baseURL)
 * @param {string[]} [o.origins]        own origins when attached (the page's origin); with
 *                                      an own server they are derived from host:port
 * @param {number} [o.ttlMs]    session lifetime (0 = no expiry); afterwards every request fails
 * @param {number} [o.requestTimeoutMs] how long to wait for the PC to answer
 * @param {number} [o.pingMs] how often to check that the page is still there; it is dropped
 *                                      after two checks without an answer
 * @param {string} [o.baseDir]          parent of the 0700 session dir
 * @param {string[]} [o.allowOrigins]   extra browser origins allowed to open the WebSocket
 * @param {boolean} [o.staticToken] accept the session token written to token_file
 * @param {(presented:string)=>(string|null)} [o.verifyToken] extra token check (e.g. short-lived
 *                                      tokens minted for logged-in users); returns who it is, or null
 * @param {string} [o.sessionTokenPath] URL the page may POST to (same origin, with cookies) for a
 *                                      token of the host's login session (WHEEL enableAuth)
 * @param {boolean} [o.confirmSignatures] the page starts with "confirm every signature" ticked
 * @param {(req:object)=>boolean} [o.allowUpgrade] extra gate for WebSocket upgrades (address filter)
 * @param {boolean} [o.listenUpgrade] attached only: false = do not listen for upgrades on the
 *                                      server; the host calls the returned handleUpgrade itself
 *                                      (several relays behind one path, e.g. one per WHEEL user)
 * @param {boolean} [o.takeover] a newly authenticated page replaces the connected one (closed
 *                                      with 4002 "replaced by another tab") instead of getting 409;
 *                                      only for relays whose every token belongs to one person
 * @param {Function} [o.WebSocketServer] ws's WebSocketServer class (default: import("ws"))
 * @param {(entry:object)=>void} [o.log] receives one object per event (JSON-line logger)
 */
export async function startRelayServer(o = {}) {
  const host = o.host || "127.0.0.1";
  const ttlMs = o.ttlMs ?? 3600 * 1000;
  const requestTimeoutMs = o.requestTimeoutMs ?? 60000;
  const pingMs = o.pingMs ?? DEFAULT_PING_MS;
  if (!Number.isFinite(pingMs) || pingMs <= 0) {
    throw new Error("agent relay: the ping interval must be a positive number");
  }
  const log = o.log || (() => {});
  const base = normalizeBase(o.basePath);
  const wsPath = `${base}${WS_PATH}`;
  const attached = Boolean(o.server);
  const useStaticToken = o.staticToken !== false;
  const WebSocketServer = o.WebSocketServer || (await import("ws")).WebSocketServer;
  const session = crypto.randomBytes(6).toString("hex");
  const token = useStaticToken ? crypto.randomBytes(32).toString("base64url") : null;
  const startedAt = Date.now();
  const expiresAt = ttlMs > 0 ? startedAt + ttlMs : Infinity;

  const dir = fs.mkdtempSync(path.join(o.baseDir || defaultBaseDir(), "wheel-agent-relay-"));
  fs.chmodSync(dir, 0o700);
  const socketPath = path.join(dir, "agent.sock");
  const tokenFile = useStaticToken ? path.join(dir, "token") : null;
  if (tokenFile) {
    fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  }

  const listeners = new Set();
  const state = { connected: false, since: null, who: null, lastFailure: null };
  const notify = () => {
    for (const l of listeners) {
      try {
        l(status());
      }
      catch {
        // a listener must never break the relay
      }
    }
  };
  const status = () => {
    return {
      connected: state.connected,
      since: state.since,
      who: state.who,
      last_failure: state.lastFailure,
      expires_at: Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null,
    };
  };

  const emit = (e) => {
    log({ time: new Date().toISOString(), session, ...e });
  };
  let client = null; // the one authenticated WebSocket
  let nextId = 1;
  const pending = new Map(); // id -> {resolve, timer}
  let expired = false;

  const failAllPending = (reason) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.resolve({ frame: FAILURE_FRAME, result: reason });
    }
  };

  /**
   * end one request without an answer, and tell the page: it must not go on asking the person
   * @param id
   * @param reason
   */
  const giveUp = (id, reason) => {
    const p = pending.get(id);
    clearTimeout(p.timer);
    pending.delete(id);
    if (client?.readyState === 1) {
      client.send(JSON.stringify({ cancel: id }));
    }
    p.resolve({ frame: FAILURE_FRAME, result: reason });
  };

  /**
   * forward one allowed frame to the PC; resolves {frame, result} and never rejects
   * @param f
   * @param conn who asks (ssh)
   */
  const forward = (f, conn) => {
    if (expired || Date.now() >= expiresAt) {
      return Promise.resolve({ frame: FAILURE_FRAME, result: "expired" });
    }
    if (!client || client.readyState !== 1) {
      return Promise.resolve({ frame: FAILURE_FRAME, result: "no-client" });
    }
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        giveUp(id, "timeout");
      }, requestTimeoutMs);
      timer.unref();
      pending.set(id, { resolve, timer, conn });
      client.send(wrap(id, f));
    });
  };

  const onFrame = async (f, conn) => {
    const t0 = Date.now();
    const type = f[4];
    const entry = { event: "request", type: typeName(type), type_id: type };
    if (type === SSH_AGENTC_SIGN_REQUEST) {
      Object.assign(entry, describeSign(f));
    }
    if (!ALLOWED.has(type)) {
      emit({ ...entry, result: "refused", ms: 0 });
      return FAILURE_FRAME;
    }
    const r = await forward(f, conn);
    const rt = frameType(r.frame);
    let reply = r.frame;
    let result = r.result || (rt === 5 ? "agent-failure" : "ok");
    if (!r.result && !ALLOWED.get(type).includes(rt)) {
      reply = FAILURE_FRAME; // the PC answered with something we did not ask for
      result = "bad-reply";
    }
    const extra = identityCount(reply) !== undefined ? { keys: identityCount(reply) } : {};
    emit({ ...entry, ...extra, result, ms: Date.now() - t0 });
    if (result !== "ok") {
      state.lastFailure = { time: new Date().toISOString(), type: entry.type, result };
      notify();
    }
    return reply;
  };

  // --- UNIX socket (ssh-agent side) ---
  const asking = new Set(); // open connections of ssh
  const unixServer = net.createServer((conn) => {
    asking.add(conn);
    const parser = new FrameParser();
    let chain = Promise.resolve(); // answer requests on one connection in order
    conn.on("data", (chunk) => {
      let frames;
      try {
        frames = parser.push(chunk);
      }
      catch (err) {
        emit({ event: "bad-frame", error: err.message });
        conn.destroy();
        return;
      }
      for (const f of frames) {
        chain = chain.then(() => {
          return conn.destroyed ? FAILURE_FRAME : onFrame(f, conn);
        }).then((reply) => {
          if (!conn.destroyed) {
            conn.write(reply);
          }
        });
      }
    });
    conn.on("error", () => {});
    // ssh has given up (e.g. its own time limit): nobody waits for these answers any more
    conn.on("close", () => {
      asking.delete(conn);
      for (const [id, p] of pending) {
        if (p.conn === conn) {
          giveUp(id, "requester-gone");
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    unixServer.once("error", reject);
    unixServer.listen(socketPath, resolve);
  });
  fs.chmodSync(socketPath, 0o600);

  // --- HTTP: the browser signer page (static files, no secrets in them) ---
  let ownOrigins = attached ? [...(o.origins || [])] : [];
  /**
   * serve /signer/*; returns false (untouched) for any other path
   * @param req
   * @param res
   */
  const handleRequest = (req, res) => {
    let p = new URL(req.url, "http://x").pathname;
    if (!p.startsWith(`${base}/signer`)) {
      return false;
    }
    p = p.slice(base.length);
    const f = STATIC.get(p === "/signer" ? "/signer/" : p);
    if (req.method !== "GET" || !f) {
      res.writeHead(404).end();
      return true;
    }
    // attached: the page connects back to its own origin ('self' covers ws:/wss: of it)
    const connectSrc = attached
      ? "'self'"
      : ownOrigins.map((x) => {
          return x.replace(/^http/, "ws");
        }).join(" ");
    res.writeHead(200, {
      "Content-Type": f[1],
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      // only our own scripts and styles; the page may connect to this relay only
      "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; connect-src ${connectSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    });
    let body = fs.readFileSync(f[0]);
    if (o.sessionTokenPath && f[0].endsWith("index.html")) {
      // tell the page where to get a token for the host application's login session
      const attr = o.sessionTokenPath.replace(/[&"<>]/g, (c) => {
        return `&#${c.charCodeAt(0)};`;
      });
      body = body.toString("utf8").replace("<html ", () => {
        return `<html data-token-endpoint="${attr}" `;
      });
    }
    if (o.confirmSignatures && f[0].endsWith("index.html")) {
      body = body.toString("utf8").replace("<input id=\"confirm\" ", "<input id=\"confirm\" checked ");
    }
    res.end(body);
    return true;
  };
  const httpServer = attached
    ? o.server
    : http.createServer((req, res) => {
        if (!handleRequest(req, res)) {
          res.writeHead(404).end();
        }
      });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 4 + MAX_FRAME,
    // echo only the protocol name, never the bearer.<token> entry
    handleProtocols: (protos) => { return protos.has(SUBPROTOCOL) ? SUBPROTOCOL : false; },
  });
  /**
   * who presented a valid token, or null
   * @param presented
   */
  const authenticate = (presented) => {
    if (useStaticToken && tokenMatches(token, presented)) {
      return "session-token";
    }
    return presented && o.verifyToken ? o.verifyToken(presented) || null : null;
  };
  const onUpgrade = (req, sock, head) => {
    const reject = (code, why) => {
      emit({ event: "client-rejected", reason: why, remote: req.socket.remoteAddress });
      sock.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (new URL(req.url, "http://x").pathname !== wsPath) {
      // not ours: on a shared server another listener (Socket.IO) owns it
      return attached ? undefined : reject("404 Not Found", "path");
    }
    // the host application's own address filter (WHEEL acceptAddress); upgrades bypass express
    if (o.allowUpgrade && !o.allowUpgrade(req)) {
      return reject("403 Forbidden", "address");
    }
    // browsers always send Origin: only our own page (or an explicitly allowed origin) may connect
    const origin = req.headers.origin;
    if (origin !== undefined && !ownOrigins.includes(origin) && !(o.allowOrigins || []).includes(origin)) {
      return reject("403 Forbidden", "origin");
    }
    const who = authenticate(presentedToken(req));
    if (!who) {
      return reject("401 Unauthorized", "bad-token");
    }
    if (expired || Date.now() >= expiresAt) {
      return reject("410 Gone", "expired");
    }
    // a page that comes back by itself (e.g. a laptop that wakes up) never pushes out the one in use
    if (client && (!o.takeover || offeredProtocols(req).includes(RESUME_PROTO))) {
      return reject("409 Conflict", "already-connected");
    }
    if (client) {
      // the newest page of the same person wins; the old one is told why and does not reconnect
      const old = client;
      client = null;
      failAllPending("client-replaced");
      emit({ event: "client-replaced", remote: req.socket.remoteAddress, who });
      old.close(REPLACED_CODE, "replaced by another tab");
    }
    wss.handleUpgrade(req, sock, head, (ws) => {
      client = ws;
      Object.assign(state, { connected: true, since: new Date().toISOString(), who });
      emit({ event: "client-connected", remote: req.socket.remoteAddress, who });
      notify();
      /**
       * this page no longer serves; does nothing when it was replaced or already left
       * @param result what its waiting requests end with
       * @param extra added to the log entry
       */
      const leave = (result, extra = {}) => {
        if (client !== ws) {
          return; // replaced by a newer page: its requests were already failed at the takeover
        }
        client = null;
        Object.assign(state, { connected: false, since: new Date().toISOString(), who: null });
        failAllPending(result);
        emit({ event: "client-disconnected", ...extra });
        notify();
      };
      watchPage(ws, pingMs, () => {
        leave("client-lost", { reason: "no-answer" });
      });
      ws.on("message", (msg, isBinary) => {
        const m = isBinary ? unwrap(msg) : null;
        const p = m && pending.get(m.id);
        if (!p) {
          return;
        }
        pending.delete(m.id);
        clearTimeout(p.timer);
        p.resolve({ frame: frameType(m.frame) === -1 ? FAILURE_FRAME : Buffer.from(m.frame), result: frameType(m.frame) === -1 ? "bad-reply" : undefined });
      });
      ws.on("close", () => {
        leave("client-disconnected");
      });
      ws.on("error", () => {});
    });
  };
  const listenUpgrade = !attached || o.listenUpgrade !== false;
  if (listenUpgrade) {
    httpServer.on("upgrade", onUpgrade);
  }

  let port;
  let url = null;
  let signerUrl = null;
  if (!attached) {
    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(o.port || 0, host, resolve);
    });
    port = httpServer.address().port;
    const hostPart = host.includes(":") ? `[${host}]` : host;
    url = `ws://${hostPart}:${port}${WS_PATH}`;
    signerUrl = `http://${hostPart}:${port}/signer/`;
    ownOrigins = [`http://${hostPart}:${port}`];
    if (host === "127.0.0.1" || host === "::1") {
      ownOrigins.push(`http://localhost:${port}`);
    }
  }
  else if (ownOrigins.length) {
    url = `${ownOrigins[0].replace(/^http/, "ws")}${wsPath}`;
    signerUrl = `${ownOrigins[0]}${base}/signer/`;
  }

  let expiryTimer = null;
  if (Number.isFinite(expiresAt)) {
    expiryTimer = setTimeout(() => {
      expired = true;
      failAllPending("expired");
      if (client) {
        client.close(4001, "session expired");
      }
      emit({ event: "session-expired" });
    }, ttlMs);
    expiryTimer.unref();
  }

  emit({ event: "session-start", socket: socketPath, url, expires_at: Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null });

  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(expiryTimer);
    failAllPending("closed");
    for (const ws of wss.clients) {
      ws.terminate();
    }
    for (const conn of asking) {
      conn.destroy(); // an ssh that stays connected must not hold up the end of the relay
    }
    await new Promise((r) => {
      unixServer.close(() => {
        r();
      });
    });
    if (attached) {
      httpServer.off("upgrade", onUpgrade); // no-op when not listening
    }
    else {
      await new Promise((r) => {
        httpServer.close(() => {
          r();
        });
        httpServer.closeAllConnections?.();
      });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    emit({ event: "session-end" });
  };

  return {
    session,
    socketPath,
    dir,
    url,
    signerUrl,
    port,
    token,
    tokenFile,
    expiresAt,
    close,
    handleRequest,
    status,
    handleUpgrade: onUpgrade,
    onStatus: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    isConnected: () => { return Boolean(client); },
  };
}

/**
 *
 * @param argv
 */
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) {
      throw new Error(`unexpected argument ${k}`);
    }
    a[k.slice(2)] = argv[++i];
  }
  return a;
}

if (fs.existsSync(process.argv[1] ?? "") && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const a = parseArgs(process.argv.slice(2));
  const logFile = a.log;
  const log = (e) => {
    const line = `${JSON.stringify(e)}\n`;
    if (logFile) {
      fs.appendFileSync(logFile, line, { mode: 0o600 });
    }
    else {
      process.stderr.write(line);
    }
  };
  const s = await startRelayServer({
    host: a.host,
    port: a.port ? Number(a.port) : 0,
    ttlMs: a.ttl ? Number(a.ttl) * 1000 : undefined,
    requestTimeoutMs: a["request-timeout"] ? Number(a["request-timeout"]) * 1000 : undefined,
    pingMs: a.ping ? Number(a.ping) * 1000 : undefined,
    baseDir: a["base-dir"],
    allowOrigins: a["allow-origin"] ? a["allow-origin"].split(",") : undefined,
    log,
  });
  // handlers first: a caller may send SIGTERM as soon as it reads the line below, and the
  // default action would end the process without removing the session dir
  const stop = async () => {
    await s.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.stdout.write(`${JSON.stringify({ socket: s.socketPath, dir: s.dir, url: s.url, signer_url: s.signerUrl, token_file: s.tokenFile, expires_at: Number.isFinite(s.expiresAt) ? new Date(s.expiresAt).toISOString() : null, pid: process.pid })}\n`);
}
