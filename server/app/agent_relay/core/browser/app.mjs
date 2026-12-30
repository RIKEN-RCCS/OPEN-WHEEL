/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * UI wiring for the browser signer page (index.html). Logic lives in signer.mjs.
 *
 * Token input: pasted by the user, or given in the URL FRAGMENT (#token=...), which the
 * browser never sends to any server (not in request lines, access logs or Referer). The
 * page reads it once and strips it from the address bar and history entry.
 * The fragment may also carry alg=ecdsa-p256 to preselect the ECDSA fallback.
 *
 * Served by WHEEL itself (agent relay inside WHEEL, enableAuth on): the server marks the
 * page with data-token-endpoint; without a fragment token the page POSTs there for a
 * short-lived one with the WHEEL login cookie, and does so again to reconnect after the
 * WebSocket drops (e.g. WHEEL restart, network lost), unless another page is connected by then.
 * Otherwise only fragment/paste work.
 * Closed with 4002 (a newer page of the same user took over, per-user relay): no reconnect;
 * the page says so and Connect takes over again.
 * A new key replaces the old one on the open connection; other tabs of the same browser hear of it
 * (BroadcastChannel) and never go on with the old key.
 *
 * Texts are Japanese. A state starts with its English word (Connected, Not connected, ...), which
 * the manual, the badge in WHEEL and the tests use.
 */
import {
  AgentHandler,
  SILENT_CODE,
  connectRelay,
  deleteKey,
  fingerprint,
  generateKey,
  importKeyFile,
  loadKey,
  publicKeyLine,
} from "./signer.mjs";
import { wireKeyFile } from "./keyfile_ui.mjs";

const $ = (id) => {
  return document.getElementById(id);
};
// the page lives at <base>/signer/; the WebSocket and token endpoint at <base>/agent-relay
const basePath = location.pathname.replace(/signer\/?$/, "");
const relayUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${basePath}agent-relay`;
// set by the server only when it can mint tokens for a login session (WHEEL with enableAuth)
const tokenUrl = document.documentElement.dataset.tokenEndpoint || null;
// WebCrypto (crypto.subtle) exists only in a secure context: https://, or http:// on
// localhost / 127.0.0.1. Plain http on any other name has no crypto.subtle at all.
const secureContext = Boolean(window.isSecureContext && globalThis.crypto?.subtle);
const INSECURE = `このページは保護された接続ではありません（not a secure context: ${location.protocol}//${location.host}）。`
  + "ブラウザーが暗号の機能（WebCrypto）を止めるので、鍵を作ることも使うこともできません。"
  + "WHEEL を https:// で開くか、WHEEL を動かしているコンピューターで 127.0.0.1 または localhost を開いてください。";
const REQUEST = { REQUEST_IDENTITIES: "鍵の一覧", SIGN_REQUEST: "署名", OTHER: "その他" };
const RESULT = { "ok": "成功", "refused": "拒否", "malformed": "形式が不正", "unknown-key": "別の鍵のため拒否", "denied-by-user": "利用者が拒否", "cancelled": "取り消し（待ち時間が過ぎたか、接続が切れたか、鍵が変わりました）" };
let rec = null;
let ws = null;
let connecting = false;
let attempt = 0; // a connection that opens after the person did something else is closed again
let viaSession = false; // connected with a token minted for the WHEEL login session
let reconnectTimer = null;
let replaced = false; // closed by the relay because a newer page of the same user connected
const REPLACED = 4002; // relay_server.mjs REPLACED_CODE
const RECONNECTING = "接続し直しています…\u3000続く場合は、別の署名ページが開いていないか確かめ、WHEEL にログインし直してください。";
const NO_KEY = "Not connected（未接続）。鍵がないため接続できません。";
const KEY_FIRST = "先に鍵を作ってください。";
let denyOpenDialog = () => {};
const handler = new AgentHandler(null, {
  confirm: (info, signal) => {
    return $("confirm").checked ? confirmDialog(info, signal) : true;
  },
  log: logLine,
});
const keyChanged = new BroadcastChannel("wheel-signer-key");

/** a short-lived relay token for the logged-in WHEEL user, or null (no login / not WHEEL) */
async function sessionToken() {
  if (!tokenUrl) {
    return null;
  }
  try {
    const r = await fetch(tokenUrl, { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000) });
    return r.ok ? (await r.json()).token : null;
  }
  catch {
    return null;
  }
}

/**
 * connect with the WHEEL login session; true when connected
 * @param root0
 * @param root0.resume the page does it by itself, see connectRelay
 */
async function connectWithSession({ resume = false } = {}) {
  if (!tokenUrl) {
    return false;
  }
  if (!rec) {
    throw new Error(KEY_FIRST);
  }
  if (!resume) {
    startConnecting();
  }
  const mine = ++attempt;
  const t = await sessionToken();
  if (mine !== attempt) {
    return false; // the person did something else meanwhile
  }
  if (!t) {
    if (!resume) {
      endConnection("Not connected（未接続）。WHEEL にログインしてから、もう一度「接続」を押してください。");
    }
    return false;
  }
  await connect(t, { session: true, resume });
  return true;
}

function stopReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

/**
 *
 * @param why what happened, shown in front of "reconnecting"
 */
function scheduleReconnect(why) {
  stopReconnect();
  setStatus($("conn-status"), `${why}${RECONNECTING}`, "bad");
  const timer = setTimeout(async () => {
    const ok = await connectWithSession({ resume: true }).catch(() => {
      return false;
    });
    // the person may have pressed a button meanwhile
    if (!ok && reconnectTimer === timer) {
      scheduleReconnect(why);
    }
  }, 2000);
  reconnectTimer = timer;
  showButtons();
}

/** the buttons follow the state of the connection */
function showButtons() {
  $("connect").disabled = Boolean(ws) || connecting;
  $("disconnect").disabled = !ws && !connecting && !reconnectTimer;
}

/** nobody waits for the open confirmation any more */
function dropRequests() {
  handler.drop();
  denyOpenDialog();
}

/**
 * end the connection, and any attempt to get one, on purpose
 * @param text what the page shows
 */
function endConnection(text) {
  attempt++;
  stopReconnect();
  viaSession = false;
  replaced = false;
  connecting = false;
  const old = ws;
  ws = null; // its close must not look like a drop
  dropRequests();
  old?.close(1000);
  setStatus($("conn-status"), text, "bad");
  showButtons();
}

/** a connection the person asked for: ends the one there is */
function startConnecting() {
  endConnection("Connecting（接続しています）…");
  $("conn-status").className = "";
  connecting = true;
  showButtons();
}

/**
 * use this key from now on (null: none), also on the open connection
 * @param next
 */
async function useKey(next) {
  rec = next;
  handler.setKey(next);
  denyOpenDialog();
  await showKey();
}

/**
 * @param text what the person does next
 */
function showNext(text) {
  $("key-next").textContent = text;
  $("key-next").hidden = false;
}

/**
 * @param el
 * @param text
 * @param cls
 */
function setStatus(el, text, cls = "") {
  el.textContent = text;
  el.className = cls;
}

/**
 * @param e
 */
function logLine(e) {
  const li = document.createElement("li");
  li.textContent = `${new Date(e.time).toLocaleTimeString("ja-JP")} ${REQUEST[e.name] ?? e.name}: ${RESULT[e.result] ?? e.result}`
    + (e.user !== undefined ? `、ユーザー ${e.user}` : "") + (e.data_len !== undefined ? `、${e.data_len} バイト` : "");
  $("log").prepend(li);
}

async function showKey() {
  if (!rec) {
    setStatus($("key-status"), "No key（鍵がありません）。「新しい鍵を作る」を押すか、お持ちの鍵を読み込んでください。", "bad");
    $("pubkey").value = "";
    return;
  }
  const shown = rec;
  const fp = await fingerprint(shown.blob);
  if (rec === shown) {
    setStatus($("key-status"), `${shown.alg} の鍵 ${fp} / ${shown.imported ? "読み込み" : "作成"} ${new Date(shown.created).toLocaleString("ja-JP")}`, "ok");
    $("pubkey").value = publicKeyLine(shown);
  }
}

/**
 * per-signature confirmation in a modal dialog
 * @param info
 * @param signal
 */
function confirmDialog(info, signal) {
  const d = $("confirm-dialog");
  $("c-fp").textContent = `${info.fp} (${info.key_type})`;
  $("c-user").textContent = info.user ?? "（SSH ログインの署名ではありません）";
  $("c-service").textContent = info.service ?? "-";
  $("c-len").textContent = `${info.data_len} バイト`;
  return new Promise((resolve) => {
    const done = (ok) => {
      $("c-allow").onclick = null;
      $("c-deny").onclick = null;
      d.onclose = null;
      denyOpenDialog = () => {};
      if (d.open) {
        d.close();
      }
      resolve(ok);
    };
    $("c-allow").onclick = () => {
      done(true);
    };
    $("c-deny").onclick = () => {
      done(false);
    };
    d.onclose = () => {
      if (!d.open) { // the event of the dialog before this one may come late
        done(false);
      }
    }; // Esc = deny
    const deny = () => {
      done(false);
    };
    denyOpenDialog = deny;
    signal?.addEventListener("abort", () => {
      if (denyOpenDialog === deny) {
        deny();
      }
    });
    d.showModal();
  });
}

/**
 * @param token
 * @param root0
 * @param root0.session
 * @param root0.resume
 */
async function connect(token, { session = false, resume = false } = {}) {
  if (!rec) {
    throw new Error(KEY_FIRST);
  }
  if (!resume) {
    startConnecting();
  }
  const mine = ++attempt;
  viaSession = session;
  let opened;
  try {
    opened = await connectRelay(relayUrl, token.trim(), handler, {
      resume,
      onClose: (ev, sock) => {
        if (ws !== sock) {
          return; // an older connection we already replaced
        }
        ws = null;
        dropRequests();
        showButtons();
        if (ev.code === REPLACED) {
          // a newer signer page of the same WHEEL user took over: never fight it by reconnecting
          replaced = true;
          setStatus($("conn-status"), "Replaced by another tab（別のタブに交代）。同じ WHEEL ユーザーが新しく開いた署名ページが、代わりに署名します。このタブに戻すときは「接続」を押してください。", "bad");
          return;
        }
        const why = ev.code === SILENT_CODE
          ? "Disconnected（切断）。WHEEL から応答がなくなりました。"
          : `Disconnected（切断、コード ${ev.code}${ev.reason ? `: ${ev.reason}` : ""}）。`;
        if (viaSession && ev.code !== 1000) {
          scheduleReconnect(why);
        }
        else {
          setStatus($("conn-status"), `${why}もう一度使うときは、WHEEL の端末に出たトークンを貼り付けて「接続」を押してください。`, "bad");
        }
      },
    });
  }
  catch (err) {
    if (mine === attempt) {
      connecting = false;
      showButtons();
      if (!resume) {
        setStatus($("conn-status"), err.message, "bad");
      }
    }
    throw err;
  }
  if (mine !== attempt) {
    opened.close(1000);
    throw new Error("接続を取りやめました。");
  }
  connecting = false;
  ws = opened;
  stopReconnect();
  $("token").value = "";
  showButtons();
  setStatus($("conn-status"), "Connected（接続中）。WHEEL を使う間は、このタブを開いたままにしてください。", "ok");
}

/**
 * @param alg
 */
async function generate(alg) {
  const had = Boolean(rec);
  const text = `${had ? "新しい鍵に替えました。前の鍵は、もう使えません。" : "新しい鍵を作りました。"}`
    + "次に、上の公開鍵を接続先に登録してください。登録するまで、接続先にはログインできません。"
    + (had ? "接続先に残っている前の公開鍵の行は、消してください。" : "");
  return takeKey(() => {
    return generateKey(alg);
  }, text);
}

/**
 * use an existing key of the person; the file and the passphrase stay in this page
 * @param text
 * @param passphrase
 */
async function importKey(text, passphrase = "") {
  return takeKey(() => {
    return importKeyFile(text, passphrase);
  }, "お持ちの鍵を読み込みました。この鍵を登録済みの接続先には、そのままログインできます。");
}

/**
 * get a key, use it from now on, and connect when logged in to WHEEL
 * @param get
 * @param text what the person does next
 */
async function takeKey(get, text) {
  if (!secureContext) {
    throw new Error(INSECURE);
  }
  const next = await get();
  await useKey(next);
  keyChanged.postMessage("changed");
  showNext(text);
  if (!ws && !connecting) {
    if (tokenUrl) {
      await connectWithSession().catch(() => {}); // logged in to WHEEL: no token needed
    }
    else {
      setStatus($("conn-status"), "Not connected（未接続）。トークンを貼り付けて「接続」を押してください。", "bad");
    }
  }
  return publicKeyLine(next);
}

/** forget the key: first in this page, so that nothing is signed any more, then in the browser */
async function removeKey() {
  endConnection(NO_KEY);
  await useKey(null);
  await deleteKey();
  keyChanged.postMessage("changed");
  showNext("鍵を削除しました。接続先に登録した公開鍵の行も、消してください。");
}

/** another tab of this browser made a new key or deleted it */
keyChanged.onmessage = async () => {
  const next = await loadKey();
  if (!next) {
    endConnection(NO_KEY);
  }
  else if (!rec) {
    setStatus($("conn-status"), "Not connected（未接続）。「接続」を押してください。", "bad");
  }
  await useKey(next);
  showNext(next
    ? "別のタブで、鍵を替えました。前の鍵は、もう使えません。上の公開鍵が接続先に登録されているか、確かめてください。"
    : "別のタブで、鍵を削除しました。");
};

/**
 * a button's action on the key; a failure (e.g. the browser's storage is full) is shown, not lost
 * @param action
 */
async function withKeyError(action) {
  try {
    await action();
  }
  catch (err) {
    showNext(`鍵の操作に失敗しました。ページを開き直して、もう一度お試しください。（${err.message}）`);
  }
}

// read and strip the fragment before anything else
const frag = new URLSearchParams(location.hash.slice(1));
if (location.hash) {
  history.replaceState(null, "", location.pathname);
}
if (frag.get("alg")) {
  $("alg").value = frag.get("alg");
}

$("generate").onclick = async () => {
  if (rec && !window.confirm("今の鍵を、新しい鍵に置き換えますか？ 今の鍵を登録した接続先には、新しい鍵を登録するまでログインできなくなります。")) {
    return;
  }
  await withKeyError(() => {
    return generate($("alg").value);
  });
};
wireKeyFile({
  usable: secureContext,
  hasKey: () => {
    return Boolean(rec);
  },
  importKey,
});
$("delete").onclick = () => {
  return withKeyError(removeKey);
};
$("copy").onclick = () => {
  navigator.clipboard?.writeText($("pubkey").value);
};
// no token typed on a page served by WHEEL with login: connect with the login session
$("connect").onclick = async () => {
  try {
    if ($("token").value.trim() || !tokenUrl) {
      await connect($("token").value);
    }
    else {
      await connectWithSession();
    }
  }
  catch (err) {
    if (!rec) {
      setStatus($("conn-status"), `Not connected（未接続）。${err.message}`, "bad");
    }
  }
};
const disconnect = () => {
  endConnection("Disconnected（切断）。もう一度使うときは「接続」を押してください。");
};
$("disconnect").onclick = disconnect;

// small API for automation and tests (same capabilities as the buttons)
window.wheelSigner = {
  ready: (async () => {
    if (!secureContext) {
      $("context-error").textContent = INSECURE;
      $("context-error").hidden = false;
      setStatus($("key-status"), "No key（鍵を使えません）。上の説明をご覧ください。", "bad");
      setStatus($("conn-status"), "Not connected（未接続）。鍵がないため接続できません。", "bad");
      for (const id of ["generate", "delete", "copy", "connect"]) {
        $(id).disabled = true;
      }
      return;
    }
    await useKey(await loadKey());
    if (frag.get("token") && rec) {
      await connect(frag.get("token")).catch(() => {});
    }
    else if (rec) {
      await connectWithSession().catch(() => {});
    }
  })(),
  generate,
  importKey,
  connect,
  secureContext,
  relayUrl,
  disconnect,
  connectWithSession,
  publicKey: () => { return rec ? publicKeyLine(rec) : null; },
  key: () => { return rec; },
  connected: () => { return Boolean(ws && ws.readyState === WebSocket.OPEN); },
  replaced: () => { return replaced; },
  handleFrame: async (bytes) => { return Array.from(await new AgentHandler(rec).handleFrame(new Uint8Array(bytes))); },
};
