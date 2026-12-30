/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Single process. A restart discards all pending decisions.
//
//Who may decide. With WHEEL login: a person logged in to WHEEL in the browser, and no token file
//exists. Without login: whoever has the review token. An AI agent (or a task it writes) runs as
//the same OS user and can read that file, so approval is only as strong as login being on.
//Not covered: a process of that OS user that writes to WHEEL's files (e.g. adds itself a user) or
//reads the browser's cookies.
import { remoteHost } from "../db/db.js";
import { hostProblem } from "./hostText.js";
import { safeHostText } from "./publicHost.js";
import { access, unsupportedSsh } from "./connectionAccess.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { bearerMatches } from "./collab_core/revisionLog.js";
import { getLogger } from "../logSettings.js";

const pending = new Map();
const lifetime = 10 * 60 * 1000;
let enabled = false;

//Show only connection settings, never arbitrary fields from legacy GUI records.
function connectionView(host) {
  const view = { snapshot: access.view(host), lastResult: access.lastResult(host) };
  if (unsupportedSsh(host) || hostProblem(host))
    view.invalid = true;

  for (const key of ["name", "host", "user", "username", "port", "keyFile", "path", "rcfile", "useGfarm"]) {
    const value = host[key];
    if (typeof value === "string") {
      if (!safeHostText(value)) {
        view.invalid = true;
        continue;
      }
      view[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      view[key] = value;
    }
  }
  return view;
}

function audit(item, result, user) {
  getLogger().info(`host-review ${item.request} ${item.action} ${result}${user ? ` by ${JSON.stringify(user)}` : ""}`);
}

function expire() {
  for (const [id, item] of pending) {
    if (item.expires <= Date.now()) {
      pending.delete(id);
      audit(item, "expired");
    }
  }
}

export function propose(action, before, after, apply) {
  if (!enabled)
    throw new Error("Host review is disabled");
  expire();
  if (pending.size >= 64)
    throw new Error("Host review queue full");
  const request = randomUUID();
  const expires = Date.now() + lifetime;
  const item = { request, action, before, after, expires, apply };
  pending.set(request, item);
  audit(item, "pending");
  return { pending: true, request, expires };
}

function ownOrigin(req) {
  return `${req.protocol}://${req.headers.host}`;
}

/**
 * @param {object} app - WHEEL's express app (after the session middlewares)
 * @param {string} route - path of the review page
 * @param {string} mcpToken - the agents' token, which must never open the review
 * @param {boolean} [login] - whether people log in to WHEEL
 */
export function mountReview(app, route, mcpToken, login = false) {
  let secret;
  if (!login) {
    const file = process.env.WHEEL_REVIEW_TOKEN_FILE;
    if (!file)
      return;
    secret = fs.readFileSync(file, "utf8").trim();
    if (secret.length < 32 || secret === mcpToken)
      throw new Error("Separate host review credential required");
  }
  enabled = true;
  const page = fs.readFileSync(new URL("./hostReview.html", import.meta.url), "utf8");
  const tokenField = /<label id="token-field">.*?<\/label>/;
  if (!tokenField.test(page))
    throw new Error("hostReview.html has no token field");
  const forPerson = (name)=>{
    return page.replace(tokenField, ()=>{
      return `<p id="reviewer">${name.replace(/[&<>"]/g, (c)=>{
        return `&#${c.charCodeAt(0)};`;
      })} としてログインしています。</p>`;
    });
  };
  const loginPage = path.posix.join(route, "../login");
  const origins = (process.env.WHEEL_AGENT_RELAY_ORIGINS || "").split(",").filter((e)=>{
    return URL.canParse(e);
  })
    .map((e)=>{
      return new URL(e).origin;
    });
  app.use(route, (req, res, next)=>{
    res.removeHeader("Access-Control-Allow-Origin");
    res.set("Cache-Control", "no-store");
    res.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    //Names of this machine and the ones set for WHEEL only, so that no other site's name can lead here (DNS rebinding).
    const host = (req.headers.host || "").toLowerCase();
    const named = origins.filter((e)=>{
      return new URL(e).host === host;
    });
    if (named.length === 0 && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))
      return res.sendStatus(403);
    //A proxy that ends https leaves http here, so the name set for WHEEL counts as well.
    const { origin } = req.headers;
    if (origin && origin !== ownOrigin(req) && !named.includes(origin))
      return res.sendStatus(403);
    next();
  });
  app.get(route, (req, res)=>{
    if (req.path.endsWith("/"))
      return res.redirect(route);
    if (login && !req.user?.username) {
      //WHEEL's login (routes/login.js) goes back to returnTo once. This fixed path only: nothing
      //of the request, so a link cannot choose where a person lands after typing the password.
      if (req.session)
        req.session.returnTo = route;
      return res.redirect(loginPage);
    }
    return res.type("html").send(login ? forPerson(req.user.username) : page);
  });
  app.get(route + "/ui.js", (req, res)=>{
    return res.type("js").send(
      fs.readFileSync(new URL("./reviewUI.js", import.meta.url), "utf8")
    );
  });
  app.post(route, async (req, res)=>{
    const user = login ? req.user?.username : undefined;
    if (login ? !user : !bearerMatches(secret, req.headers.authorization))
      return res.sendStatus(401);
    //The browser adds the login cookie to any request: accept only this page's own.
    if (login && (!req.headers.origin || !req.is("application/json")))
      return res.sendStatus(403);
    expire();
    const { request, decision } = req.body ?? {};
    if (decision === "hosts") {
      const hosts = remoteHost.getAll().map(connectionView);
      return res.json({ hosts });
    }
    if (decision === "allow" || decision === "revoke") {
      if (typeof request?.id !== "string")
        return res.sendStatus(400);
      const host = remoteHost.get(request.id);
      if (!host || (decision === "allow" && connectionView(host).invalid))
        return res.sendStatus(409);
      if (!access.decide(request, decision === "allow"))
        return res.sendStatus(409);
      if (login)
        audit({ request: request.id, action: "ssh" }, decision === "allow" ? "allowed" : "revoked", user);
      return res.json({ applied: true });
    }
    if (decision === "list")
      return res.json([...pending.values()].map((entry)=>{
        return Object.fromEntries(Object.entries(entry).filter(([key])=>{
          return key !== "apply";
        }));
      }));
    if (!["approve", "reject"].includes(decision))
      return res.sendStatus(400);
    const item = pending.get(request);
    if (!item)
      return res.sendStatus(404);
    pending.delete(request);
    if (decision === "reject") {
      audit(item, "rejected", user);
      return res.json({ rejected: true });
    }
    try {
      const result = await item.apply();
      audit(item, "applied", user);
      return res.json(result);
    } catch {
      audit(item, "failed", user);
      return res.sendStatus(409);
    }
  });
}
