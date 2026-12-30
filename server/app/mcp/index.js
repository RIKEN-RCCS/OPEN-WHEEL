/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * MCP endpoint embedded in the WHEEL server.
 *
 * Transport: MCP Streamable HTTP at `${baseURL}/mcp` (stateful sessions).
 * Auth:      Bearer token (MCP clients cannot carry WHEEL's GUI session cookie).
 *            Token is read from WHEEL_MCP_TOKEN_FILE (or WHEEL_MCP_TOKEN). The global
 *            IP filter of index.js still applies because this is mounted on the same app.
 *            Optional (WHEEL_MCP_USER_TOKENS=1, see userTokens.js): a WHEEL user's own token
 *            also opens a session, which then belongs to that user; every later request of
 *            the session must carry the same token.
 * Sessions:  a client that goes away without DELETE would leave its session behind. A session
 *            without a request for WHEEL_MCP_SESSION_IDLE_SECONDS (default 28800 = 8 hours,
 *            0 = never) is closed; its ID is then answered 404 like after a restart. An open
 *            request or event stream, or a run that the session started, keeps it.
 */
import { enableAccessChecks } from "./connectionAccess.js";
import { mountReview } from "./hostReview.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { getLogger } from "../logSettings.js";
import { registerTools } from "./tools.js";
import { forgetAgent } from "./changeNotice.js";
import { forgetRefusals } from "./editHold.js";
import { enablePersonMessages, personMessages } from "./personMessage.js";
import { bearerMatches } from "./collab_core/revisionLog.js";
import { verifyUserToken } from "./userTokens.js";

function loadToken() {
  if (process.env.WHEEL_MCP_TOKEN) {
    return process.env.WHEEL_MCP_TOKEN.trim();
  }
  if (process.env.WHEEL_MCP_TOKEN_FILE) {
    return fs.readFileSync(process.env.WHEEL_MCP_TOKEN_FILE, "utf8").trim();
  }
  return null;
}

//7 days. A timer of Node.js takes up to 24 days; beyond that it would fire at once.
const MAX_IDLE_SECONDS = 604800;
function readIdleSeconds(text = "28800") {
  if (!/^\d+$/.test(text) || Number(text) > MAX_IDLE_SECONDS)
    throw new Error(`WHEEL_MCP_SESSION_IDLE_SECONDS must be 0 to ${MAX_IDLE_SECONDS}`);
  return Number(text);
}

/**
 * Calls close() when nothing has used a session for idleMs. The timer never keeps WHEEL running.
 * @param {number} idleMs - 0: never
 * @param {Function} inUse - () => true while something else than a request needs the session
 * @param {Function} close - ends the session
 */
function idleWatch(idleMs, inUse, close) {
  let open = 0;
  let timer;
  const wait = ()=>{
    clearTimeout(timer);
    if (idleMs === 0 || open > 0)
      return;
    timer = setTimeout(()=>{
      return inUse() ? wait() : close();
    }, idleMs);
    timer.unref();
  };
  return {

    /**@param {import("express").Response} res - keeps the session until it is sent or its client is gone */
    use(res) {
      if (res.destroyed)
        return;
      open++;
      clearTimeout(timer);
      res.once("close", ()=>{
        open--;
        wait();
      });
    },
    end() {
      idleMs = 0;
      clearTimeout(timer);
    }
  };
}

/**
 * mount the MCP endpoint on WHEEL's express app
 * @param {import("express").Express} app - WHEEL's express app
 * @param {string} baseURL - WHEEL's baseURL
 * @param {{enableAuth: boolean}} [cfg] - whether people log in to WHEEL
 */
export function mountMcp(app, baseURL = "/", { enableAuth = false } = {}) {
  const logger = getLogger();
  const token = loadToken();
  if (token && token.length < 32)
    throw new Error("The MCP token must have 32 characters or more, for example from: openssl rand -hex 32");
  if (!token) {
    logger.warn("MCP endpoint disabled: set WHEEL_MCP_TOKEN or WHEEL_MCP_TOKEN_FILE");
    return;
  }
  const idleMs = readIdleSeconds(process.env.WHEEL_MCP_SESSION_IDLE_SECONDS) * 1000;
  enableAccessChecks();
  enablePersonMessages();
  mountReview(app, path.posix.join(baseURL || "/", "host-review"), token, enableAuth);
  const endpoint = path.posix.join(baseURL || "/", "mcp");

  /**@type {Record<string, StreamableHTTPServerTransport>} */
  const transports = {};

  /**who opened each session: {shared: true} or {user, tokenId} (a per-user token) */
  const principals = {};

  /**@type {Record<string, {use: Function, end: Function}>} */
  const watches = {};
  //MCP 2025-11-25, Transports, "Session Management": an unknown or ended session is 404, and the
  //client then starts a new one (rules 3 and 4). A request without a session ID stays 400 (rule 2).
  //Sessions live in this process only, so after a restart every earlier ID is unknown.
  const noSession = (res, sessionId)=>{
    const [status, code, message] = sessionId
      ? [404, -32001, "Session not found. WHEEL was restarted or the session ended. Start a new session."]
      : [400, -32000, "Bad Request: Mcp-Session-Id header is required"];
    res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
  };
  const samePrincipal = (a, b)=>{
    return a.shared ? Boolean(b.shared) : a.tokenId === b.tokenId;
  };
  const guard = (req, res, next)=>{
    if (bearerMatches(token, req.headers.authorization)) {
      req.mcpPrincipal = { shared: true };
    } else {
      const u = verifyUserToken(req.headers.authorization);
      if (!u?.ok) {
        const message = u?.reason === "revoked"
          ? "unauthorized: this MCP token was revoked"
          : u?.reason === "expired" ? "unauthorized: this MCP token has expired" : "unauthorized";
        res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null });
        return;
      }
      req.mcpPrincipal = { user: u.user, tokenId: u.id };
    }
    //a session belongs to the token that opened it
    const sid = req.headers["mcp-session-id"];
    if (sid && principals[sid] && !samePrincipal(principals[sid], req.mcpPrincipal)) {
      noSession(res, sid);
      return;
    }
    next();
  };

  app.post(endpoint, guard, async (req, res)=>{
    const sessionId = req.headers["mcp-session-id"];
    let transport = sessionId ? transports[sessionId] : undefined;
    if (!transport) {
      if (sessionId || !isInitializeRequest(req.body)) {
        noSession(res, sessionId);
        return;
      }
      let hasRun;
      const watch = idleWatch(idleMs, ()=>{
        return hasRun?.();
      }, ()=>{
        logger.info("MCP session closed: no request for a long time");
        void transport.close().catch(()=>{
          return logger.warn("Could not close an unused MCP session");
        });
      });
      watch.use(res);
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: ()=>{ return randomUUID(); },
        onsessioninitialized: (sid)=>{
          transports[sid] = transport;
          principals[sid] = req.mcpPrincipal;
          watches[sid] = watch;
          logger.info(`MCP session started${req.mcpPrincipal.user ? ` for WHEEL user "${req.mcpPrincipal.user}" (token ${req.mcpPrincipal.tokenId})` : ""}`);
        }
      });
      let editor;
      transport.onclose = ()=>{
        watch.end();
        if (transport.sessionId) {
          delete watches[transport.sessionId];
          delete transports[transport.sessionId];
          delete principals[transport.sessionId];
        }
        forgetAgent(editor);
        forgetRefusals(editor);
        personMessages.forget(editor);
      };
      const server = new McpServer({ name: "wheel-mcp", version: "0.1.0" });
      ({ editor, hasRun } = registerTools(server, req.mcpPrincipal));
      await server.connect(transport);
      //Only the initial response establishes a session. A client that never
      //receives it may have no ID with which to request cleanup.
      if (res.destroyed)
        return transport.close();
      //writableFinished can become true after destroy() without a finish event.
      const interrupted = ()=>{
        void transport.close().catch(()=>{
          return logger.warn("Could not close interrupted MCP initialization");
        });
      };
      res.once("close", interrupted);
      res.once("finish", ()=>{
        return res.off("close", interrupted);
      });
    } else {
      watches[sessionId].use(res);
    }
    await transport.handleRequest(req, res, req.body);
  });

  const sessionRequest = async (req, res)=>{
    const sessionId = req.headers["mcp-session-id"];
    const transport = sessionId && transports[sessionId];
    if (!transport) {
      noSession(res, sessionId);
      return;
    }
    watches[sessionId].use(res);
    //a client that vanished without closing its stream is noticed by the system
    req.socket.setKeepAlive(true, 60000);
    await transport.handleRequest(req, res);
  };
  app.get(endpoint, guard, sessionRequest);
  app.delete(endpoint, guard, sessionRequest);
  logger.info(`MCP endpoint mounted at ${endpoint}`);
}
