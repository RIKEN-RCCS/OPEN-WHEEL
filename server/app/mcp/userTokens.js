/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Off by default: per-user MCP tokens (WHEEL_MCP_USER_TOKENS=1, needs WHEEL login).
 *
 * A logged-in WHEEL user creates and revokes their own MCP bearer tokens on <base>/mcp-token/.
 * The token is shown once; the store keeps only its SHA-256 (collab_core/userTokenStore.js, file
 * WHEEL_MCP_USER_TOKENS_FILE, default <WHEEL_CONFIG_DIR>/mcp-user-tokens.json, mode 0600).
 * An MCP session opened with such a token belongs to that user: the session's room ("mcp:<uuid>",
 * what WHEEL passes to createSsh as clientID) records the user and the token id, so the per-user
 * signer (agent_relay/mount.js, runOwner) signs that session's runs with that user's key only.
 * Every request of the session must present the same token: after revocation or expiry the
 * session's next request is refused, and an ssh connection opened for it later is refused too.
 * The shared token (WHEEL_MCP_TOKEN[_FILE]) keeps working as before.
 * Token values are never logged.
 */
import path from "node:path";
import fs from "node:fs";
import { getLogger } from "../logSettings.js";
import { createUserTokenStore, TOKEN_PREFIX } from "./collab_core/userTokenStore.js";
import { addPageScript } from "./pageScripts.js";

const state = { on: false, store: null };

/**
 * MCP room ("mcp:<uuid>") -> {user, tokenId}, for sessions opened with a per-user token. Kept after the
 * session has ended: its run can open ssh later, and must not count as a run of the shared token then.
 */
const rooms = new Map();

export function userTokensOn() {
  return state.on;
}

/**
 * @param {string|undefined} header - Authorization header
 * @returns {null | {ok: true, user, id} | {ok: false, reason}} - null: not a per-user token (or off)
 */
export function verifyUserToken(header) {
  if (!state.on || typeof header !== "string" || !header.startsWith(`Bearer ${TOKEN_PREFIX}`)) {
    return null;
  }
  return state.store.verify(header.slice(7).trim());
}

export function setRoomOwner(room, owner) {
  if (owner?.user) {
    rooms.set(room, { user: owner.user, tokenId: owner.tokenId });
  }
}

/**
 * who is behind an MCP room
 * @returns {null | {user, tokenId, active: boolean}} - null: the shared token (no WHEEL user)
 */
export function mcpRoomOwner(room) {
  const o = rooms.get(room);
  if (!o) {
    return null;
  }
  return { ...o, active: state.on && state.store.isActive(o.tokenId) };
}

function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) {
    return false;
  }
  const extra = (process.env.WHEEL_AGENT_RELAY_ORIGINS || "").split(",").map((s)=>{
    return s.trim().replace(/\/+$/, "");
  })
    .filter(Boolean);
  return o === `${req.protocol}://${req.headers.host}` || extra.includes(o);
}

/**
 * @param {object} app - WHEEL's express app (after session/passport middlewares)
 * @param {string} baseURL - WHEEL's baseURL
 * @param {{enableAuth: boolean}} cfg -
 */
export function mountMcpTokens(app, baseURL, cfg) {
  if (process.env.WHEEL_MCP_USER_TOKENS !== "1") {
    return;
  }
  const logger = getLogger();
  if (!cfg.enableAuth) {
    logger.warn("MCP user tokens: WHEEL_MCP_USER_TOKENS=1 needs WHEEL login (enableAuth); ignored");
    return;
  }
  const file = process.env.WHEEL_MCP_USER_TOKENS_FILE
    || path.join(process.env.WHEEL_CONFIG_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname), "../config"), "mcp-user-tokens.json");
  state.store = createUserTokenStore(file);
  state.on = true;
  const base = `${String(baseURL || "/").replace(/\/+$/, "")}/mcp-token`;
  const asset = (name)=>{
    return fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
  };

  app.use(base, (req, res, next)=>{
    res.removeHeader("Access-Control-Allow-Origin");
    res.set("Cache-Control", "no-store");
    res.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    next();
  });
  //GUI entry point (WHEEL's Home): a small link, shown only to a logged-in user
  addPageScript("./mcp-token/link.js", ["home"]);
  app.get(`${base}/link.js`, (req, res)=>{
    res.type("js").send(asset("tokenLink.js"));
  });
  app.get(`${base}/ui.js`, (req, res)=>{
    res.type("js").send(asset("tokenUI.js"));
  });
  app.get([base, `${base}/`], (req, res)=>{
    if (req.originalUrl.split("?")[0] === base) {
      return res.redirect(`${base}/`);
    }
    if (!req.user) {
      return res.redirect(`${String(baseURL || "/").replace(/\/+$/, "")}/login`);
    }
    return res.type("html").send(asset("tokenPage.html"));
  });

  const api = (handler)=>{
    return (req, res)=>{
      if (!req.user?.username) {
        return res.status(401).json({ error: "log in to WHEEL first" });
      }
      if (req.method === "POST" && (!sameOrigin(req) || !req.is("application/json"))) {
        return res.status(403).json({ error: "foreign origin" });
      }
      return handler(req, res, req.user.username);
    };
  };
  app.get(`${base}/tokens`, api((req, res, user)=>{
    res.json({ user, tokens: state.store.list(user) });
  }));
  app.post(`${base}/tokens`, api((req, res, user)=>{
    const { label = "", expires_in_days: days = null } = req.body ?? {};
    let expiresInSeconds = null;
    if (days !== null && days !== "") {
      const d = Number(days);
      expiresInSeconds = Number.isFinite(d) && d > 0 ? Math.round(d * 86400) : -1;
    }
    try {
      const made = state.store.create(user, { label, expiresInSeconds });
      logger.info(`MCP user tokens: WHEEL user "${user}" created token ${made.id}${made.expires_at ? ` (expires ${made.expires_at})` : ""}`);
      res.status(201).json(made);
    } catch (err) {
      res.status(err.code === "TOO_MANY" ? 409 : 400).json({ error: err.message });
    }
  }));
  app.post(`${base}/tokens/revoke`, api((req, res, user)=>{
    const id = req.body?.id;
    if (typeof id !== "string" || !state.store.revoke(user, id)) {
      return res.status(404).json({ error: "no such token of yours" });
    }
    logger.info(`MCP user tokens: WHEEL user "${user}" revoked token ${id}`);
    return res.json({ revoked: id });
  }));
  logger.info(`MCP user tokens on (WHEEL_MCP_USER_TOKENS=1): page ${base}/, store ${path.basename(file)}`);
}
