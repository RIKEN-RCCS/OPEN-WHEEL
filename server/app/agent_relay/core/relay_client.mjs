#!/usr/bin/env node
/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Agent relay, user-PC side.
 *
 * Connects to relay_server.mjs over a WebSocket (bearer token), receives ssh-agent
 * requests and forwards them to the user's own ssh-agent at SSH_AUTH_SOCK. The private
 * key never leaves that agent; only identities lists and signatures go back.
 * Defense in depth: only REQUEST_IDENTITIES and SIGN_REQUEST are forwarded here too.
 *
 * CLI:  SSH_AUTH_SOCK=... node server/app/agent_relay/core/relay_client.mjs --url ws://HOST:PORT/agent-relay
 *         (--token-file FILE | env WHEEL_RELAY_TOKEN) [--confirm]
 *   --confirm  print each sign request (key fingerprint, remote user) and require "y" on stdin
 */
import fs from "node:fs";
import net from "node:net";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import {
  ALLOWED,
  FAILURE_FRAME,
  FrameParser,
  MAX_FRAME,
  SSH_AGENTC_SIGN_REQUEST,
  describeSign,
  frameType,
  typeName,
  unwrap,
  wrap,
} from "./protocol.mjs";

/**
 * send one frame to the local agent and read exactly one reply frame
 * @param sockPath
 * @param f
 * @param timeoutMs
 */
function askAgent(sockPath, f, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const parser = new FrameParser();
    let done = false;
    const finish = (r) => {
      if (!done) {
        done = true;
        conn.destroy();
        resolve(r);
      }
    };
    const conn = net.createConnection(sockPath, () => {
      conn.write(f);
    });
    conn.setTimeout(timeoutMs, () => {
      finish(FAILURE_FRAME);
    });
    conn.on("data", (c) => {
      try {
        const frames = parser.push(c);
        if (frames.length) {
          finish(Buffer.from(frames[0]));
        }
      }
      catch {
        finish(FAILURE_FRAME);
      }
    });
    conn.on("error", () => {
      finish(FAILURE_FRAME);
    });
    conn.on("close", () => {
      finish(FAILURE_FRAME);
    });
  });
}

/**
 * @param {object} o
 * @param {string} o.url          relay WebSocket URL
 * @param {string} o.token        bearer token
 * @param {string} [o.agentSock]  local agent socket (default SSH_AUTH_SOCK)
 * @param {(info:object)=>Promise<boolean>} [o.confirm] asked before every sign request
 * @param {(entry:object)=>void} [o.log]
 * @returns {Promise<{ws: WebSocket, close: ()=>Promise<void>, closed: Promise<number>}>}
 *          rejects if the server refuses the connection (e.g. wrong token)
 */
export function startRelayClient(o) {
  const agentSock = o.agentSock || process.env.SSH_AUTH_SOCK;
  if (!agentSock) {
    return Promise.reject(new Error("no local ssh-agent: set SSH_AUTH_SOCK"));
  }
  const log = o.log || (() => {});
  const ws = new WebSocket(o.url, { headers: { Authorization: `Bearer ${o.token}` }, maxPayload: 4 + MAX_FRAME });
  let confirmChain = Promise.resolve(); // one confirmation prompt at a time

  const handle = async (id, f) => {
    const type = frameType(f);
    const entry = { time: new Date().toISOString(), type: typeName(type) };
    if (!ALLOWED.has(type)) {
      log({ ...entry, result: "refused" });
      return FAILURE_FRAME;
    }
    if (type === SSH_AGENTC_SIGN_REQUEST) {
      const info = describeSign(f);
      Object.assign(entry, info);
      if (o.confirm) {
        const ok = await (confirmChain = confirmChain.then(() => {
          return o.confirm(info);
        }, () => {
          return false;
        }));
        if (!ok) {
          log({ ...entry, result: "denied-by-user" });
          return FAILURE_FRAME;
        }
      }
    }
    const reply = await askAgent(agentSock, f);
    log({ ...entry, result: frameType(reply) === 5 ? "agent-failure" : "ok" });
    return reply;
  };

  ws.on("message", (msg, isBinary) => {
    const m = isBinary ? unwrap(msg) : null;
    if (!m) {
      return;
    }
    handle(m.id, Buffer.from(m.frame)).then((reply) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(wrap(m.id, reply));
      }
    });
  });

  const closed = new Promise((resolve) => {
    ws.on("close", (code) => {
      resolve(code);
    });
  });
  return new Promise((resolve, reject) => {
    ws.once("open", () => {
      resolve({
        ws,
        closed,
        close: async () => {
          ws.close();
          await closed;
        },
      });
    });
    ws.once("unexpected-response", (req, res) => {
      reject(new Error(`relay refused the connection: HTTP ${res.statusCode}`));
      ws.terminate();
    });
    ws.once("error", (err) => {
      reject(err);
    });
  });
}

/** stdin y/N prompt for --confirm */
function stdinConfirm() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const lines = [];
  const waiters = [];
  rl.on("line", (l) => {
    (waiters.shift() || ((x) => {
      lines.push(x);
    }))(l);
  });
  const next = () => {
    return lines.length
      ? Promise.resolve(lines.shift())
      : new Promise((r) => {
          waiters.push(r);
        });
  };
  return async (info) => {
    process.stderr.write(`sign request: key ${info.fp} (${info.key_type}), remote user ${info.user ?? "?"}, `
      + `service ${info.service ?? "?"}, ${info.data_len} bytes. Allow? [y/N] `);
    return /^y(es)?$/i.test((await next()).trim());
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
    if (k === "--confirm") {
      a.confirm = true;
    }
    else if (k.startsWith("--")) {
      a[k.slice(2)] = argv[++i];
    }
    else {
      throw new Error(`unexpected argument ${k}`);
    }
  }
  return a;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const a = parseArgs(process.argv.slice(2));
  const token = a["token-file"] ? fs.readFileSync(a["token-file"], "utf8").trim() : process.env.WHEEL_RELAY_TOKEN;
  if (!a.url || !token) {
    process.stderr.write("usage: relay_client.mjs --url URL (--token-file F | WHEEL_RELAY_TOKEN=...) [--confirm]\n");
    process.exit(2);
  }
  try {
    const c = await startRelayClient({
      url: a.url,
      token,
      confirm: a.confirm ? stdinConfirm() : undefined,
      log: (e) => { process.stderr.write(`${JSON.stringify(e)}\n`); },
    });
    process.stderr.write(`${JSON.stringify({ event: "connected", url: a.url, agent: process.env.SSH_AUTH_SOCK })}\n`);
    const code = await c.closed;
    process.stderr.write(`${JSON.stringify({ event: "disconnected", code })}\n`);
    process.exit(0);
  }
  catch (err) {
    process.stderr.write(`${JSON.stringify({ event: "error", error: err.message })}\n`);
    process.exit(1);
  }
}
