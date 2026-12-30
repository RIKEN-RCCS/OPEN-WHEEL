/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Per-user bearer tokens: a token belongs to one user, is shown once at creation,
 * and only its SHA-256 is kept. Tokens are 32 random bytes, so a fast hash is enough (nothing
 * to brute-force); comparison is constant-time over every stored hash. Optional expiry.
 * Revoked rows are kept (without the token) so a revoked token gets a clear "revoked" answer.
 *
 * The store is one JSON file, written atomically with mode 0600; a file that others can read
 * is refused at load. Single process: the in-memory copy is authoritative.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_PREFIX = "wmcp_";
const MAX_ACTIVE_PER_USER = 20;
const MAX_LIFETIME_S = 366 * 24 * 3600;
const KEEP_DEAD_MS = 30 * 24 * 3600 * 1000;
const LABEL = /^[\p{L}\p{N} ._:@()-]{0,64}$/u;

const digest = (token)=>{
  return createHash("sha256").update(token, "utf8")
    .digest();
};

/**
 * @param {string} file - the JSON store (created on first write)
 * @param {{now?: function(): number}} opts - clock (tests)
 */
export function createUserTokenStore(file, { now = Date.now } = {}) {
  let rows = [];
  if (fs.existsSync(file)) {
    const st = fs.statSync(file);
    if ((st.mode & 0o077) !== 0) {
      throw new Error(`token store ${path.basename(file)} is readable by other users (needs mode 0600)`);
    }
    rows = JSON.parse(fs.readFileSync(file, "utf8")).tokens || [];
  }

  const state = (r)=>{
    if (r.revoked_at) {
      return "revoked";
    }
    return r.expires_at && Date.parse(r.expires_at) <= now() ? "expired" : "active";
  };
  const view = (r)=>{
    return { id: r.id, label: r.label, created_at: r.created_at, expires_at: r.expires_at, state: state(r) };
  };
  const save = ()=>{
    const cut = now() - KEEP_DEAD_MS;
    rows = rows.filter((r)=>{
      const dead = r.revoked_at || (state(r) === "expired" ? r.expires_at : null);
      return !dead || Date.parse(dead) > cut;
    });
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, tokens: rows }, null, 1)}\n`, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
    fs.chmodSync(file, 0o600);
  };

  return {
    file,

    /**
     * @param {string} user - owner
     * @param {{label?: string, expiresInSeconds?: (number|null)}} opts -
     * @returns {{id, token, label, created_at, expires_at}} - the only time the token is returned
     */
    create(user, { label = "", expiresInSeconds = null } = {}) {
      if (typeof user !== "string" || user.length === 0) {
        throw Object.assign(new Error("no user"), { code: "BAD_USER" });
      }
      if (typeof label !== "string" || !LABEL.test(label)) {
        throw Object.assign(new Error("label: up to 64 letters, digits, spaces or ._:@()-"), { code: "BAD_INPUT" });
      }
      if (expiresInSeconds !== null && !(Number.isInteger(expiresInSeconds) && expiresInSeconds > 0 && expiresInSeconds <= MAX_LIFETIME_S)) {
        throw Object.assign(new Error("expiry: whole seconds, at most 366 days, or none"), { code: "BAD_INPUT" });
      }
      if (rows.filter((r)=>{
        return r.user === user && state(r) === "active";
      }).length >= MAX_ACTIVE_PER_USER) {
        throw Object.assign(new Error(`at most ${MAX_ACTIVE_PER_USER} active tokens per user: revoke one first`), { code: "TOO_MANY" });
      }
      const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const t = now();
      const row = {
        id: randomBytes(6).toString("hex"),
        user,
        label,
        hash: digest(token).toString("hex"),
        created_at: new Date(t).toISOString(),
        expires_at: expiresInSeconds === null ? null : new Date(t + expiresInSeconds * 1000).toISOString(),
        revoked_at: null
      };
      rows.push(row);
      save();
      return { ...view(row), token };
    },

    /**the user's tokens (never the token or its hash); revoked ones are left out */
    list(user) {
      return rows.filter((r)=>{
        return r.user === user && !r.revoked_at;
      }).map(view);
    },

    /**@returns {boolean} - false if the id is not one of the user's own live tokens */
    revoke(user, id) {
      const r = rows.find((x)=>{
        return x.id === id && x.user === user && !x.revoked_at;
      });
      if (!r) {
        return false;
      }
      r.revoked_at = new Date(now()).toISOString();
      save();
      return true;
    },

    /**
     * @param {string} presented - the token as sent by a client
     * @returns {{ok: true, user, id} | {ok: false, reason: ("unknown"|"revoked"|"expired")}} -
     */
    verify(presented) {
      if (typeof presented !== "string" || !presented.startsWith(TOKEN_PREFIX) || presented.length > 200) {
        return { ok: false, reason: "unknown" };
      }
      const d = digest(presented);
      let hit = null;
      for (const r of rows) {
        //no early exit: every stored hash is compared
        if (timingSafeEqual(Buffer.from(r.hash, "hex"), d) && !hit) {
          hit = r;
        }
      }
      if (!hit) {
        return { ok: false, reason: "unknown" };
      }
      const s = state(hit);
      return s === "active" ? { ok: true, user: hit.user, id: hit.id } : { ok: false, reason: s };
    },

    /**is token id still usable (not revoked, not expired) */
    isActive(id) {
      const r = rows.find((x)=>{
        return x.id === id;
      });
      return Boolean(r) && state(r) === "active";
    }
  };
}
