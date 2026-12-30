/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//WHEEL MCP tokens page (mcp/userTokens.js). Same-origin JSON calls with the login cookie.
const $ = (id)=>{
  return document.getElementById(id);
};
const say = (text, bad)=>{
  $("status").textContent = text;
  $("status").className = bad ? "bad" : "ok";
};
const day = (iso)=>{
  return iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "never";
};

async function call(path, body) {
  const r = await fetch(path, body === undefined
    ? { credentials: "same-origin", cache: "no-store" }
    : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(()=>{
    return {};
  });
  if (!r.ok) {
    throw new Error(data.error || `HTTP ${r.status}`);
  }
  return data;
}

async function refresh() {
  const { user, tokens } = await call("tokens");
  $("user").textContent = user;
  const rows = $("rows");
  rows.replaceChildren();

  for (const t of tokens) {
    const tr = document.createElement("tr");
    tr.dataset.id = t.id;

    for (const [text, cls] of [[t.id, "mono"], [t.label || "-"], [day(t.created_at)], [day(t.expires_at)], [t.state, t.state === "active" ? "ok" : "bad"]]) {
      const td = document.createElement("td");
      td.textContent = text;
      if (cls) {
        td.className = cls;
      }
      tr.append(td);
    }
    const td = document.createElement("td");
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Revoke";
    b.className = "revoke";
    b.addEventListener("click", async ()=>{
      try {
        await call("tokens/revoke", { id: t.id });
        say(`Token ${t.id} revoked.`);
        await refresh();
      } catch (err) {
        say(err.message, true);
      }
    });
    td.append(b);
    tr.append(td);
    rows.append(tr);
  }
  if (tokens.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.textContent = "No tokens yet.";
    tr.append(td);
    rows.append(tr);
  }
}

$("create").addEventListener("click", async ()=>{
  try {
    const made = await call("tokens", { label: $("label").value.trim(), expires_in_days: $("days").value || null });
    $("new-token").value = made.token;
    $("created").hidden = false;
    $("label").value = "";
    say(`Token ${made.id} created.`);
    await refresh();
  } catch (err) {
    say(err.message, true);
  }
});
$("copy").addEventListener("click", ()=>{
  navigator.clipboard?.writeText($("new-token").value).then(()=>{
    say("Copied.");
  }, ()=>{
    $("new-token").select();
  });
});
refresh().catch((err)=>{
  say(err.message, true);
});
