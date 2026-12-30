/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * WHEEL GUI entry point for per-user MCP tokens: a small fixed link to <base>/mcp-token/.
 * Loaded by WHEEL's Home page (pageScripts.js adds it while the feature is on).
 * Shows only when the feature is on and the user is logged in (the token list answers 200).
 */
const listUrl = new URL("tokens", import.meta.url);
const pageUrl = new URL("./", import.meta.url);

const r = await fetch(listUrl, { credentials: "same-origin", cache: "no-store" }).catch(()=>{
  return null;
});
if (r?.ok) {
  const a = document.createElement("a");
  a.id = "wheel-mcp-token-link";
  a.href = pageUrl.href;
  a.target = "wheel-mcp-token";
  a.rel = "noopener";
  a.textContent = "MCP tokens";
  a.title = "Create or revoke your own tokens for AI agents (MCP)";
  a.style.cssText = "position:fixed;z-index:3000;bottom:12px;right:12px;padding:4px 12px;border-radius:14px;"
    + "font:500 13px/1.4 system-ui,sans-serif;text-decoration:none;color:#fff;background:#1d4f73;"
    + "box-shadow:0 1px 3px rgba(0,0,0,.4)";
  document.body.append(a);
}
