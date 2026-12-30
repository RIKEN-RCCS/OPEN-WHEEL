/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * WHEEL GUI entry point for the browser ssh signer: a small badge with the relay status
 * (connected / not connected) that opens <base>/signer/ in a new tab. It is the last item of the
 * second row of WHEEL's tool bar, so it takes its own space and covers no other item.
 * Loaded by WHEEL's pages as <script type="module" src="./agent-relay/badge.js">
 * (mcp/pageScripts.js adds it while the relay is on; no client rebuild needed).
 * Removes itself when the relay is not enabled (status 404).
 * WHEEL_AGENT_RELAY_PER_USER=1: the status is the logged-in user's own signer, and the badge
 * names that user.
 */
const statusUrl = new URL("status", import.meta.url);
const signerUrl = new URL("../signer/", import.meta.url);

const a = document.createElement("a");
a.id = "wheel-signer-badge";
a.href = signerUrl.href;
a.target = "wheel-signer";
a.rel = "noopener";
a.style.cssText = "flex:0 1 auto;min-width:0;margin:0 12px;"
  + "display:flex;align-items:center;gap:6px;padding:4px 12px;border-radius:14px;"
  + "font:500 13px/1.4 system-ui,sans-serif;text-decoration:none;color:#fff;background:#555;"
  + "box-shadow:0 1px 3px rgba(0,0,0,.4)";
const dot = document.createElement("span");
dot.style.cssText = "flex:none;width:9px;height:9px;border-radius:50%;background:#bbb";
const label = document.createElement("span");
label.style.cssText = "overflow:hidden;white-space:nowrap;text-overflow:ellipsis";
label.textContent = "SSH signer: ...";
a.append(dot, label);

/**WHEEL's client draws the tool bar after this script starts, and may draw it again */
function place() {
  const row = document.querySelector(".v-app-bar .v-toolbar__extension");
  if (!row) {
    return;
  }
  if (a.parentNode !== row) {
    row.append(a);
  }
  //Home has no buttons in this row: keep the badge at the right there too
  a.style.marginLeft = row.childElementCount > 1 ? "12px" : "auto";
}
let placing;

const REQUEST = { REQUEST_IDENTITIES: "鍵の一覧", SIGN_REQUEST: "署名" };
const RESULT = {
  "timeout": "時間内に答えがありませんでした",
  "client-lost": "署名ページとの通信が切れました",
  "client-disconnected": "署名ページが閉じられたか、切断されました",
  "client-replaced": "別の署名ページに交代しました",
  "requester-gone": "答える前に、SSH の待ち時間が過ぎました",
  "no-client": "署名ページがつながっていませんでした",
  "agent-failure": "署名ページが断りました"
};

function show(s) {
  const on = Boolean(s.connected);
  a.dataset.state = on ? "connected" : "not-connected";
  a.style.background = on ? "#1b5e20" : "#8a1c1c";
  dot.style.background = on ? "#69f0ae" : "#ff8a80";
  const whose = s.per_user && s.user ? ` (${s.user})` : "";
  a.dataset.user = s.per_user && s.user ? s.user : "";
  label.textContent = `SSH signer${whose}: ${on ? "connected（接続中）" : "not connected（未接続）"}`;
  let title = on ? `署名ページとつながっています（${new Date(s.since).toLocaleString("ja-JP")} から）` : "押すと署名ページが開きます。WHEEL を使う間は、そのタブを開いたままにしてください。";
  if (s.per_user) {
    title += `\n自分が始めた実行は、自分の署名ページ${s.user ? `（WHEEL ユーザー ${s.user}）` : ""}の鍵だけを使います。`;
  }
  if (s.login) {
    title = "WHEEL にログインし直してください。署名ページの状態を確かめられません。";
  }
  if (s.last_failure) {
    title += `\n最後に失敗した要求: ${REQUEST[s.last_failure.type] ?? s.last_failure.type}、${RESULT[s.last_failure.result] ?? s.last_failure.result}（${new Date(s.last_failure.time).toLocaleString("ja-JP")}）`;
  }
  a.title = title;
}

async function poll() {
  try {
    const r = await fetch(statusUrl, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (r.status === 404) {
      clearInterval(placing);
      a.remove();
      return;
    }
    //no answer about the state (e.g. 401 after WHEEL was restarted): never keep showing the old one
    show(r.ok ? await r.json() : { connected: false, login: r.status === 401 });
    if (r.ok) {
      placing ??= setInterval(place, 250);
    }
  } catch {
    show({ connected: false });
  }
  setTimeout(poll, 2000);
}
poll();
