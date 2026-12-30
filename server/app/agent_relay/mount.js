/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The agent relay INSIDE the WHEEL server process.
 *
 * Enabled with WHEEL_AGENT_RELAY=1. Then, on WHEEL's own HTTP(S) server and origin:
 *   <base>/signer/              browser signer page (key in this origin's IndexedDB)
 *   <base>/agent-relay          WebSocket the page answers ssh-agent requests on
 *   <base>/agent-relay/status   {enabled, connected, ...} for the GUI badge
 *   <base>/agent-relay/token    POST: short-lived one-time relay token for a logged-in
 *                               WHEEL user (enableAuth only)
 *   <base>/agent-relay/badge.js the GUI entry point (link + status), loaded by WHEEL's pages
 * and process.env.SSH_AUTH_SOCK = the relay socket, which is what ssh-client-wrapper (and
 * the ssh it spawns) use when a remotehost has no keyFile / identityAgent of its own.
 *
 * Tokens: enableAuth off (single user) -> one session token generated at startup, printed
 * ONCE to the console as <signer URL>#token=... (fragment: never sent to a server) and kept
 * in a 0600 file next to the socket. enableAuth on -> no static token; the page asks for a
 * 60 s single-use token with the user's session cookie.
 *
 * While MCP is on, the page asks the person before every signature unless they switch that off: a
 * local task that an agent wrote runs as WHEEL's own user and could ask the relay socket itself.
 *
 * Env: WHEEL_AGENT_RELAY_ORIGINS  extra origins the page may be served from (comma list,
 *                                 e.g. https://wheel.example.org); loopback is always allowed
 *      WHEEL_AGENT_RELAY_DIR      parent dir of the 0700 socket dir (default XDG_RUNTIME_DIR or /tmp)
 *      WHEEL_AGENT_RELAY_LOG      JSON-line event log (default <WHEEL_CONFIG_DIR>/agent-relay.log)
 *      WHEEL_AGENT_RELAY_REQUEST_TIMEOUT  seconds to wait for the page to answer (default 60)
 *      WHEEL_AGENT_RELAY_PING     seconds between two checks that the page is still there; it is
 *                                 dropped after two checks without an answer (default 10)
 *
 * Off by default: WHEEL_AGENT_RELAY_PER_USER=1 (needs enableAuth). One relay socket
 * per logged-in WHEEL user, served only by that user's signer page. An ssh connection that WHEEL
 * opens for a run uses the socket of the user who started the run (the Socket.IO client that
 * sent the operation; MCP runs: the owner of the session's per-user MCP token (mcp/userTokens.js,
 * WHEEL_MCP_USER_TOKENS=1), else the user named in WHEEL_AGENT_RELAY_MCP_USER, else none). No user,
 * or no page of that user connected: the connection is refused at once, never signed with
 * another user's key. process.env.SSH_AUTH_SOCK points to a socket no page can ever serve.
 * The remote-host page's connection test (outside createSsh) is routed to the user of the page that
 * asked (agentRelayClient / agentRelayTestRefused). A newer signer page of a user replaces the
 * older one (closed with 4002 "replaced by another tab") instead of getting 409.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { IpFilter } from "express-ipfilter";
import { getLogger } from "../logSettings.js";
import { getSio } from "../core/global.js";
import { presentedToken, startRelayServer } from "./core/relay_server.mjs";
import { mcpRoomOwner } from "../mcp/userTokens.js";
import { fromThisMachine } from "../mcp/localOnly.js";
import { addPageScript } from "../mcp/pageScripts.js";
import { isUnderWay } from "../mcp/editable.js";
import { currentFileRequest } from "./ownConnection.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MINT_TTL_MS = 60 * 1000;

/**the mounted relay (one per WHEEL process), for status and error hints */
const current = { relay: null, signerPath: null };

/**per-user mode only: WHEEL user name -> {relay, controlDir} (relay and dirs made at first token) */
const perUser = { on: false, users: new Map() };
const hash = (t)=>{
  return crypto.createHash("sha256").update(t)
    .digest("hex");
};

/**
 * ws is not a direct WHEEL dependency, but Socket.IO's engine.io always ships one;
 * take it from there instead of adding a dependency.
 */
function loadWebSocketServer() {
  const req = createRequire(import.meta.url);
  try {
    return req("ws").WebSocketServer;
  } catch {
    const eio = createRequire(req.resolve("socket.io")).resolve("engine.io");
    return createRequire(eio)("ws").WebSocketServer;
  }
}

function ownOrigins(useHttp, port) {
  const scheme = useHttp ? "http" : "https";
  const dflt = (useHttp && port === 80) || (!useHttp && port === 443);
  const hp = (h)=>{
    return dflt ? `${scheme}://${h}` : `${scheme}://${h}:${port}`;
  };
  const extra = (process.env.WHEEL_AGENT_RELAY_ORIGINS || "").split(",").map((s)=>{
    return s.trim().replace(/\/+$/, "");
  })
    .filter(Boolean);
  return [...extra, hp("127.0.0.1"), hp("localhost"), hp("[::1]")];
}

/**
 * the last failed request, in words; no parentheses: preparationReason.js reads the hint up to ")"
 * @param {object} f - status().last_failure
 */
function failureText(f) {
  const why = {
    "timeout": ", the signer page did not answer in time",
    "requester-gone": ", ssh stopped waiting before the signer page answered",
    "client-lost": ", the connection to the signer page was lost",
    "client-disconnected": ", the signer page was closed or disconnected",
    "client-replaced": ", another signer page took over"
  }[f.result] || "";
  return `last request ${f.type} -> ${f.result}${why}`;
}

/**text appended to WHEEL's "ssh connection failed" error, so the cause is visible in the log/GUI */
export function agentRelayHint(hostinfo) {
  if (perUser.on) {
    const u = [...perUser.users].find(([, e])=>{
      return e.relay?.socketPath === hostinfo?.identityAgent;
    });
    if (!u) {
      return "";
    }
    const s = u[1].relay.status();
    if (!s.connected) {
      return ` (the browser ssh signer of WHEEL user "${u[0]}", who started this run, is not connected: ${u[0]} must open ${current.signerPath} and keep it open while WHEEL connects to remote hosts)`;
    }
    return s.last_failure ? ` (browser ssh signer of "${u[0]}": ${failureText(s.last_failure)})` : "";
  }
  const r = current.relay;
  if (!r) {
    return "";
  }
  const s = r.status();
  if (!s.connected) {
    return ` (WHEEL's browser ssh signer is not connected: open ${current.signerPath} in your browser and keep it open while WHEEL connects to remote hosts)`;
  }
  return s.last_failure ? ` (browser ssh signer: ${failureText(s.last_failure)})` : "";
}

export function agentRelayStatus(user) {
  if (perUser.on) {
    const r = perUser.users.get(user)?.relay;
    return { enabled: true, per_user: true, user, ...(r ? r.status() : { connected: false, since: null, who: null, last_failure: null }) };
  }
  return current.relay ? { enabled: true, ...current.relay.status() } : { enabled: false };
}

/**
 * who started the operation WHEEL is opening ssh for (per-user mode)
 * @param {string} clientID - what WHEEL passes to createSsh: a Socket.IO id (GUI), "mcp:<room>" (MCP)
 * @returns {{user: (string|null), via: string}} -
 */
export function runOwner(clientID) {
  if (typeof clientID === "string" && clientID.startsWith("mcp:")) {
    //a session opened with a WHEEL user's own MCP token (WHEEL_MCP_USER_TOKENS=1) is that user's,
    //as long as the token is not revoked or expired
    const o = mcpRoomOwner(clientID);
    if (o) {
      return o.active ? { user: o.user, via: "MCP" } : { user: null, via: "MCP", revoked: o.user };
    }
    //the shared bearer token carries no WHEEL user
    return { user: process.env.WHEEL_AGENT_RELAY_MCP_USER || null, via: "MCP" };
  }
  const socket = typeof clientID === "string" ? getSio()?.sockets.sockets.get(clientID) : undefined;
  return { user: socket?.request?.user?.username || null, via: socket ? "GUI" : "WHEEL" };
}

/**
 * must this person open the signer page before WHEEL can log in for them?
 * @param {string} clientID - see runOwner
 * @returns {string|null} - address of the page, null if it is connected or not used
 */
export function agentRelayPageToOpen(clientID) {
  const s = agentRelayStatus(perUser.on ? runOwner(clientID).user : undefined);
  return s.enabled && !s.connected ? current.signerPath : null;
}

/**
 * per-user mode: the hostinfo for one ssh connection, pointed at the run owner's relay socket
 * (-oIdentityAgent, preferred by ssh over SSH_AUTH_SOCK) and the owner's own ControlMaster dir.
 * Throws at once if the owner is unknown or has no signer page connected. Off: unchanged.
 * @param {object} hostinfo - settings about to be given to ssh-client-wrapper
 * @param {string} clientID - see runOwner
 * @param {string} [what] - what the user started, for the message ("run", "connection test")
 * @returns {object} - hostinfo (a copy when routed)
 */
export function agentRelayRoute(hostinfo, clientID, what = "run") {
  if (!perUser.on) {
    return hostinfo;
  }
  const { user, via, revoked } = runOwner(clientID);
  const where = `ssh to ${hostinfo?.name || hostinfo?.host || "this host"}`;
  let msg = null;
  if (revoked) {
    msg = `${where} refused: this ${what} was started over MCP with an MCP token of WHEEL user "${revoked}" that has since been revoked or has expired`;
  } else if (!user) {
    msg = via === "MCP"
      ? `${where} refused: this ${what} was started over MCP, which carries no WHEEL user, and with WHEEL_AGENT_RELAY_PER_USER=1 a ${what} signs only with the key of the user who started it (set WHEEL_AGENT_RELAY_MCP_USER=<WHEEL user> to sign MCP runs with that user's signer page)`
      : `${where} refused: no WHEEL user started this operation, and with WHEEL_AGENT_RELAY_PER_USER=1 ssh signs only with the key of the user who started the ${what}`;
  } else if (!perUser.users.get(user)?.relay?.isConnected()) {
    msg = `${where} refused: WHEEL user "${user}" started this ${what}, but ${user}'s browser ssh signer is not connected (${user} must open ${current.signerPath} while logged in as ${user}; other users' keys are never used)`;
  }
  if (msg) {
    getLogger().warn(`agent relay: ${msg}`);
    const err = new Error(msg);
    err.code = "AGENT_RELAY_NO_SIGNER";
    throw err;
  }
  const e = perUser.users.get(user);
  return { ...hostinfo, identityAgent: e.relay.socketPath, ControlPersistDir: e.controlDir };
}

/**
 * per-user mode: the ssh-client-wrapper class for a connection made outside createSsh/openSsh
 * (the remote-host page's connection test): every instance is routed like agentRelayRoute.
 * Off: Ctor itself.
 * @param {Function} Ctor - ssh-client-wrapper's class
 * @param {string} clientID - see runOwner (the Socket.IO id of the page that asked)
 * @returns {Function} -
 */
export function agentRelayClient(Ctor, clientID) {
  if (!perUser.on) {
    return Ctor;
  }
  return class extends Ctor {
    constructor(hostinfo, ...rest) {
      super(agentRelayRoute(hostinfo, clientID, "connection test"), ...rest);
    }
  };
}

/**
 * per-user mode, the remote-host page's connection test (WHEEL's tryToConnect handler): when the
 * tester has no signer page connected (or no WHEEL user), answer at once with the reason, to the
 * page that asked only (not to every user's pages), instead of a confusing ssh failure.
 * @param {object} hostinfo - the host to test
 * @param {string} clientID - the Socket.IO id of the page that asked
 * @param {Function} cb - the handler's callback; gets {code, message} when refused
 * @returns {boolean} - true when refused (cb was called)
 */
export function agentRelayTestRefused(hostinfo, clientID, cb) {
  if (!perUser.on) {
    return false;
  }
  try {
    agentRelayRoute(hostinfo || {}, clientID, "connection test");
    return false;
  } catch (err) {
    if (err.code !== "AGENT_RELAY_NO_SIGNER") {
      throw err;
    }
    getSio()?.to(clientID)
      .emit("logERR", `connection test failed: ${err.message}`);
    cb({ code: err.code, message: err.message });
    return true;
  }
}

/**
 * per-user mode: drop a pooled ssh connection that belongs to another user (or none), so a run
 * never reuses another user's authenticated master (e.g. a storage host kept between runs).
 * A request that is refused anyway, or that comes while a run may need the connection, leaves it alone.
 * @param {Map|undefined} pool - sshManager's entries of the project (hostinfo id -> {ssh, hostinfo})
 * @param {string} id - hostinfo id
 * @param {string} clientID - see runOwner
 */
export async function agentRelayForgetOther(pool, id, clientID) {
  const entry = pool?.get(id);
  if (!perUser.on || !entry) {
    return;
  }
  const mine = perUser.users.get(runOwner(clientID).user)?.relay?.socketPath;
  if (mine && entry.hostinfo?.identityAgent === mine) {
    return;
  }
  const request = currentFileRequest();
  agentRelayRoute(entry.hostinfo, clientID, request ? "request for remote files" : "run");
  if (request && isUnderWay(request.projectRootDir)) {
    throw notOwner(entry.hostinfo, "a run of this project is using it. Try again when the run has ended");
  }
  pool.delete(id);
  await Promise.resolve(entry.ssh?.disconnect?.()).catch(()=>{});
}

function notOwner(hostinfo, why) {
  const err = new Error(`the open ssh connection to ${hostinfo?.name || hostinfo?.host || "this host"} belongs to another WHEEL user: ${why}`);
  err.code = "AGENT_RELAY_NOT_OWNER";
  getLogger().warn(`agent relay: ${err.message}`);
  return err;
}

/**
 * per-user mode: refuse a person's request for remote files over another user's connection
 * @param {object|undefined} entry - sshManager's entry that is about to be used
 */
export function agentRelayCheckOwner(entry) {
  const request = currentFileRequest();
  if (!perUser.on || !entry || !request) {
    return;
  }
  const mine = perUser.users.get(request.user)?.relay?.socketPath;
  if (!mine || entry.hostinfo?.identityAgent !== mine) {
    throw notOwner(entry.hostinfo, "open the remote files again to connect with your own key");
  }
}

/**
 * @param {object} app      - WHEEL's express app (after session/passport middlewares)
 * @param {object} server   - WHEEL's http(s) server (Socket.IO is attached to it too)
 * @param {string} baseURL  - WHEEL's baseURL
 * @param {object} cfg      - {enableAuth, useHttp, port, acceptAddress}
 */
export async function mountAgentRelay(app, server, baseURL, cfg) {
  if (process.env.WHEEL_AGENT_RELAY !== "1") {
    return null;
  }
  const logger = getLogger();
  const base = String(baseURL || "/").replace(/\/+$/, "");
  const origins = ownOrigins(cfg.useHttp, cfg.port);
  const logFile = process.env.WHEEL_AGENT_RELAY_LOG
    || path.join(process.env.WHEEL_CONFIG_DIR || path.resolve(here, "../config"), "agent-relay.log");
  const ipFilter = cfg.acceptAddress ? IpFilter([cfg.acceptAddress], { mode: "allow", log: false }) : null;
  const wantPerUser = process.env.WHEEL_AGENT_RELAY_PER_USER === "1";
  if (wantPerUser && !cfg.enableAuth) {
    logger.warn("agent relay: WHEEL_AGENT_RELAY_PER_USER=1 needs WHEEL login (enableAuth); ignored, one relay for the process");
  }
  perUser.on = wantPerUser && Boolean(cfg.enableAuth);

  //minted tokens: sha256(token) -> {who, user, exp}; single use
  const minted = new Map();
  const verifyToken = (presented)=>{
    const k = hash(presented);
    const m = minted.get(k);
    minted.delete(k);
    return m && m.exp > Date.now() ? m.who : null;
  };

  const writeLog = (e, unrouted = false)=>{
    fs.appendFileSync(logFile, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    if (e.event === "request" && e.result === "no-client" && unrouted) {
      logger.warn(`agent relay: an ssh that WHEEL did not route to a WHEEL user asked WHEEL's own SSH_AUTH_SOCK for ${e.type} and got no key: with WHEEL_AGENT_RELAY_PER_USER=1 only the ssh connections of a run or of a connection test sign, each with the key of the WHEEL user who started it (ssh started some other way, e.g. inside a local task script or a git remote over ssh, has no key)`);
    } else if (e.event === "request" && e.result === "no-client") {
      logger.warn(`agent relay: ssh asked for ${e.type} but no browser signer page${e.user ? ` of WHEEL user "${e.user}"` : ""} is connected (open ${current.signerPath})`);
    }
  };
  const common = {
    server,
    basePath: base,
    origins,
    ttlMs: 0,
    requestTimeoutMs: Number(process.env.WHEEL_AGENT_RELAY_REQUEST_TIMEOUT || 60) * 1000,
    pingMs: Number(process.env.WHEEL_AGENT_RELAY_PING || 10) * 1000,
    baseDir: process.env.WHEEL_AGENT_RELAY_DIR,
    allowUpgrade: (req)=>{
      let ok = fromThisMachine(req);
      if (ok && ipFilter)
        ipFilter(req, null, (err)=>{
          ok = !err;
        });
      return ok;
    },
    confirmSignatures: Boolean(process.env.WHEEL_MCP_TOKEN || process.env.WHEEL_MCP_TOKEN_FILE),
    WebSocketServer: loadWebSocketServer()
  };

  //per-user mode: this relay serves /signer/ and is SSH_AUTH_SOCK, but accepts no page at all
  //(every token is refused), so an ssh that WHEEL did not route to a user is never signed
  const relay = await startRelayServer(perUser.on
    ? {
        ...common,
        staticToken: false,
        verifyToken: ()=>{ return null; },
        listenUpgrade: false,
        sessionTokenPath: `${base}/agent-relay/token`,
        log: (e)=>{ writeLog({ ...e, user: null }, true); }
      }
    : {
        ...common,
        staticToken: !cfg.enableAuth,
        verifyToken: cfg.enableAuth ? verifyToken : undefined,
        sessionTokenPath: cfg.enableAuth ? `${base}/agent-relay/token` : undefined,
        log: writeLog
      });
  current.relay = relay;
  current.signerPath = `${base}/signer/`;
  const dirs = [relay.dir];
  //remove the socket dirs however WHEEL stops (SIGINT already ends in process.exit();
  //SIGTERM's default would skip "exit" handlers, so keep its outcome but exit cleanly)
  process.on("exit", ()=>{
    for (const d of dirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
  if (process.listenerCount("SIGTERM") === 0) {
    process.once("SIGTERM", ()=>{
      process.exit(143);
    });
  }

  /**per-user mode: the user's relay (0700 dir, 0600 socket), made once, at the user's first token */
  const relayFor = (user)=>{
    if (!perUser.users.has(user)) {
      const entry = { relay: null, controlDir: null };
      entry.ready = startRelayServer({
        ...common,
        staticToken: false,
        listenUpgrade: false,
        //a second tab (or browser) of the same user takes over; the old page is told so
        takeover: true,
        //only a token minted for THIS user opens this relay
        verifyToken: (presented)=>{
          const m = minted.get(hash(presented));
          return m && m.user === user ? verifyToken(presented) : null;
        },
        log: (e)=>{ writeLog({ ...e, user }); }
      }).then((r)=>{
        dirs.push(r.dir);
        //this user's ssh ControlMaster sockets (ssh-client-wrapper: <dir>/scw-%C, 44 bytes, plus a
        //17-byte suffix while ssh creates it; UNIX socket paths are limited to about 104 bytes)
        let controlDir = r.dir;
        if (r.dir.length > 40) {
          controlDir = fs.mkdtempSync("/tmp/wheel-cm-");
          fs.chmodSync(controlDir, 0o700);
          dirs.push(controlDir);
        }
        Object.assign(entry, { relay: r, controlDir });
        logger.info(`agent relay: socket for WHEEL user "${user}": ${r.socketPath}`);
        return r;
      }, (err)=>{
        perUser.users.delete(user);
        throw err;
      });
      perUser.users.set(user, entry);
    }
    return perUser.users.get(user).ready;
  };
  if (perUser.on) {
    //one WebSocket path for all users: the (not yet consumed) token says whose relay takes the page
    server.on("upgrade", (req, sock, head)=>{
      if (new URL(req.url, "http://x").pathname !== `${base}/agent-relay`) {
        return; //Socket.IO's
      }
      const t = presentedToken(req);
      const m = t ? minted.get(hash(t)) : null;
      const target = m && m.exp > Date.now() ? perUser.users.get(m.user)?.relay : null;
      //no valid token: the no-page relay answers (address and origin checks, then 401)
      (target || relay).handleUpgrade(req, sock, head);
    });
  }

  const previous = process.env.SSH_AUTH_SOCK;
  process.env.SSH_AUTH_SOCK = relay.socketPath;
  delete process.env.SSH_AGENT_PID;

  const sameOrigin = (req)=>{
    return origins.includes(req.headers.origin);
  };
  app.use((req, res, next)=>{
    if (!fromThisMachine(req) || !relay.handleRequest(req, res)) {
      next();
    }
  });
  addPageScript("./agent-relay/badge.js", ["home", "workflow", "remotehost"]);
  app.get(`${base}/agent-relay/badge.js`, (req, res)=>{
    res.set({ "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.send(fs.readFileSync(path.join(here, "badge.js")));
  });
  app.get(`${base}/agent-relay/status`, (req, res)=>{
    if (cfg.enableAuth && !req.user) {
      return res.status(401).json({ error: "login required" });
    }
    //per-user mode: the caller's own signer only
    const s = agentRelayStatus(req.user?.username);
    res.set("Cache-Control", "no-store").json({ ...s, auth: cfg.enableAuth ? "session" : "token", signer: current.signerPath });
  });
  app.post(`${base}/agent-relay/token`, async (req, res)=>{
    res.set("Cache-Control", "no-store");
    if (!cfg.enableAuth) {
      return res.status(404).json({ error: "WHEEL login is off: open the signer URL printed on the WHEEL console" });
    }
    if (!req.user) {
      return res.status(401).json({ error: "log in to WHEEL first" });
    }
    if (!sameOrigin(req)) {
      return res.status(403).json({ error: "foreign origin" });
    }
    const user = req.user.username;
    if (perUser.on) {
      try {
        await relayFor(user);
      } catch (err) {
        logger.warn(`agent relay: could not start the relay of WHEEL user "${user}": ${err.message}`);
        return res.status(500).json({ error: "could not start your signer relay" });
      }
    }
    const t = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    for (const [k, v] of minted) {
      if (v.exp <= now) {
        minted.delete(k);
      }
    }
    minted.set(hash(t), { who: `user:${user}`, user, exp: now + MINT_TTL_MS });
    return res.json({ token: t, expires_in: MINT_TTL_MS / 1000, user });
  });

  logger.info(`agent relay mounted: signer page ${current.signerPath}, WebSocket ${base}/agent-relay, SSH_AUTH_SOCK=${relay.socketPath} (was ${previous || "unset"})${perUser.on ? "; one socket per WHEEL user (WHEEL_AGENT_RELAY_PER_USER=1), SSH_AUTH_SOCK is served by no page" : ""}`);
  if (relay.token) {
    //once, to the console only (not the log file): the fragment never reaches a server
    console.log(`[agent-relay] open the browser ssh signer: ${origins[0]}${current.signerPath}#token=${relay.token}`);
  } else {
    console.log(`[agent-relay] open the browser ssh signer after logging in to WHEEL: ${origins[0]}${current.signerPath}`);
  }
  return relay;
}
