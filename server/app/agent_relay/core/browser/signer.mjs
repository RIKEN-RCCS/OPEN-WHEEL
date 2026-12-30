/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Browser ssh signer: the user's key lives in this page as a
 * NON-EXTRACTABLE WebCrypto key stored in IndexedDB, and the page answers the agent
 * relay's REQUEST_IDENTITIES and SIGN_REQUEST itself. Nothing to install on the PC.
 *
 *   Ed25519 (when the browser supports it): signature = raw 64 bytes = ssh-ed25519 blob.
 *   ECDSA P-256 fallback: WebCrypto gives r||s (IEEE P1363); SSH wants
 *   string "ecdsa-sha2-nistp256" | string(mpint r | mpint s)  (RFC 5656 s3.1.2).
 *
 * An existing key of the person can be used instead of a new one: importKeyFile() (keyfile.mjs).
 *
 * Framework-free; no DOM use here except IndexedDB / WebSocket / crypto.subtle.
 */
import {
  SSH_AGENT_FAILURE,
  SSH_AGENTC_REQUEST_IDENTITIES,
  SSH_AGENT_IDENTITIES_ANSWER,
  SSH_AGENTC_SIGN_REQUEST,
  SSH_AGENT_SIGN_RESPONSE,
  agentFrame,
  agentFrameType,
  bytesEqual,
  concat,
  latin1,
  mpint,
  parseSignRequest,
  readU32,
  sshString,
  u32,
} from "./sshwire.mjs";
import { readKeyFile } from "./keyfile.mjs";

export const COMMENT = "wheel-browser";
export const SUBPROTOCOL = "wheel-agent-relay.v1";
/** relay_server.mjs RESUME_PROTO: this page reconnects by itself and must not replace another one */
const RESUME_PROTO = "wheel-agent-relay.resume";
/** close code used by this page itself when nothing has come from WHEEL for too long */
export const SILENT_CODE = 4003;
const OPEN_TIMEOUT_MS = 10000;
const DB = "wheel-browser-signer";
const STORE = "keys";
const SLOT = "default";
const FAILURE = agentFrame(SSH_AGENT_FAILURE);

/**
 * ECDSA over one NIST curve
 * @param bits
 */
function ecdsa(bits) {
  const name = `nistp${bits}`;
  const sshType = `ecdsa-sha2-${name}`;
  return {
    sshType,
    gen: { name: "ECDSA", namedCurve: `P-${bits}` },
    sign: { name: "ECDSA", hash: `SHA-${bits === 521 ? 512 : bits}` }, // RFC 5656 s6.2.1
    // raw = uncompressed point 0x04 | X | Y
    blob: (raw) => { return concat(sshString(sshType), sshString(name), sshString(raw)); },
    sig: (s) => {
      const n = s.length / 2;
      return concat(sshString(sshType), sshString(concat(mpint(s.subarray(0, n)), mpint(s.subarray(n)))));
    },
  };
}

// RFC 8332: the flags of the request say which hash; without one it would be SHA-1, which is refused
const RSA_HASHES = [[4, "sha512", "rsa-sha2-512"], [2, "sha256", "rsa-sha2-256"]];

const ALGS = {
  "ed25519": {
    sshType: "ssh-ed25519",
    gen: { name: "Ed25519" },
    sign: { name: "Ed25519" },
    blob: (raw) => { return concat(sshString("ssh-ed25519"), sshString(raw)); },
    sig: (s) => { return concat(sshString("ssh-ed25519"), sshString(s)); },
  },
  "ecdsa-p256": ecdsa(256),
  "ecdsa-p384": ecdsa(384), // imported keys only
  "ecdsa-p521": ecdsa(521), // imported keys only
  "rsa": { // imported keys only
    sshType: "ssh-rsa",
    sign: { name: "RSASSA-PKCS1-v1_5" },
  },
};

/**
 * the signature blob for one request, or null when the key cannot answer it
 * @param rec
 * @param req
 */
async function signWith(rec, req) {
  const a = ALGS[rec.alg];
  if (rec.alg !== "rsa") {
    return a.sig(new Uint8Array(await crypto.subtle.sign(a.sign, rec.privateKey, req.data)));
  }
  const [, hash, name] = RSA_HASHES.find(([flag]) => {
    return req.flags & flag;
  }) ?? [];
  return hash ? concat(sshString(name), sshString(new Uint8Array(await crypto.subtle.sign(a.sign, rec.privateKey[hash], req.data)))) : null;
}

// --- IndexedDB (a CryptoKey is structured-cloneable; it stays non-extractable) ---
/**
 *
 * @param mode
 * @param fn
 */
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(STORE);
    };
    open.onerror = () => {
      reject(open.error);
    };
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** stored key record {alg, privateKey, blob, created} or null */
export async function loadKey() {
  return (await idb("readonly", (s) => {
    return s.get(SLOT);
  })) || null;
}

/**
 *
 */
export async function deleteKey() {
  await idb("readwrite", (s) => {
    return s.delete(SLOT);
  });
}

/**
 *
 */
export async function ed25519Supported() {
  try {
    await crypto.subtle.generateKey(ALGS.ed25519.gen, false, ["sign", "verify"]);
    return true;
  }
  catch {
    return false;
  }
}

/**
 * Generate a new non-extractable key and store it (replacing any previous one).
 * @param {"auto"|"ed25519"|"ecdsa-p256"} alg  auto = Ed25519 if supported, else ECDSA P-256
 */
export async function generateKey(alg = "auto") {
  let use = alg === "auto" ? (await ed25519Supported() ? "ed25519" : "ecdsa-p256") : alg;
  if (!["ed25519", "ecdsa-p256"].includes(use)) {
    throw new Error(`unknown algorithm ${alg}`);
  }
  const pair = await crypto.subtle.generateKey(ALGS[use].gen, false, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const rec = { alg: use, privateKey: pair.privateKey, blob: ALGS[use].blob(raw), created: new Date().toISOString() };
  await idb("readwrite", (s) => {
    return s.put(rec, SLOT);
  });
  return rec;
}

/**
 * Use a key the person already has: the file is read in this page and is sent nowhere; what is
 * stored (replacing any previous key) is a non-extractable key, like the generated one.
 * @param {string} text content of the private key file
 * @param {string} passphrase
 */
export async function importKeyFile(text, passphrase) {
  const rec = { ...await readKeyFile(text, passphrase), created: new Date().toISOString(), imported: true };
  await idb("readwrite", (s) => {
    return s.put(rec, SLOT);
  });
  return rec;
}

/**
 *
 * @param rec
 */
export function publicKeyLine(rec) {
  return `${ALGS[rec.alg].sshType} ${btoa(latin1(rec.blob))} ${COMMENT}`;
}

/**
 * OpenSSH-style SHA256 fingerprint of a key blob
 * @param blob
 */
export async function fingerprint(blob) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", blob));
  return `SHA256:${btoa(latin1(h)).replace(/=+$/, "")}`;
}

/**
 * Answers agent frames with the stored key.
 *   confirm(info, signal) -> Promise<boolean>  optional, asked before every signature; signal is
 *                                       aborted when nobody waits for the answer any more
 *   log(entry)                          one object per request (never data or signatures)
 * setKey() changes the key at once, also for a connection in use: whatever still waits for the
 * former key is refused. drop() refuses what waits, e.g. when the connection is gone.
 */
export class AgentHandler {
  constructor(rec, { confirm, log } = {}) {
    this.rec = rec;
    this.confirm = confirm;
    this.log = log || (() => {});
    this.chain = Promise.resolve(); // one confirmation at a time
    this.turn = 0;
  }

  setKey(rec) {
    this.rec = rec;
    this.drop();
  }

  drop() {
    this.turn++;
  }

  /**
   * @param f
   * @param signal aborted when WHEEL no longer waits for this request
   */
  async handleFrame(f, signal) {
    const { rec, turn } = this;
    const over = () => {
      return turn !== this.turn || Boolean(signal?.aborted);
    };
    const type = agentFrameType(f);
    const entry = { time: new Date().toISOString(), type };
    if (type === SSH_AGENTC_REQUEST_IDENTITIES) {
      this.log({ ...entry, name: "REQUEST_IDENTITIES", result: "ok" });
      return agentFrame(SSH_AGENT_IDENTITIES_ANSWER, rec ? concat(u32(1), sshString(rec.blob), sshString(COMMENT)) : u32(0));
    }
    if (type !== SSH_AGENTC_SIGN_REQUEST) {
      this.log({ ...entry, name: "OTHER", result: "refused" });
      return FAILURE;
    }
    let req;
    try {
      req = parseSignRequest(f);
    }
    catch {
      this.log({ ...entry, name: "SIGN_REQUEST", result: "malformed" });
      return FAILURE;
    }
    const info = { fp: await fingerprint(req.key), key_type: req.keyType, user: req.user, service: req.service, data_len: req.data.length };
    Object.assign(entry, { name: "SIGN_REQUEST", ...info });
    if (!rec || !bytesEqual(req.key, rec.blob)) {
      this.log({ ...entry, result: "unknown-key" });
      return FAILURE;
    }
    if (this.confirm) {
      const ok = await (this.chain = this.chain.then(() => {
        return !over() && this.confirm(info, signal);
      }, () => {
        return false;
      }));
      if (!ok && !over()) {
        this.log({ ...entry, result: "denied-by-user" });
        return FAILURE;
      }
    }
    const signature = over() ? null : await signWith(rec, req);
    if (over()) {
      this.log({ ...entry, result: "cancelled" });
      return FAILURE;
    }
    if (!signature) {
      this.log({ ...entry, result: "refused" });
      return FAILURE;
    }
    this.log({ ...entry, result: "ok" });
    return agentFrame(SSH_AGENT_SIGN_RESPONSE, sshString(signature));
  }
}

/**
 * Connect to relay_server's WebSocket. The token travels as the subprotocol
 * "bearer.<token>" (browsers cannot set an Authorization header); the server echoes
 * only SUBPROTOCOL. Resolves with the open WebSocket; rejects if the server refuses.
 * Relay message = uint32 request id | agent frame, in both directions.
 * @param url
 * @param token
 * @param handler
 * @param root0
 * @param root0.onClose called once, with {code, reason} and the socket; code SILENT_CODE when WHEEL
 *   has stopped sending its regular message (network lost: the browser itself does not notice)
 * @param root0.resume the page reconnects by itself: refused while another page is connected
 */
export function connectRelay(url, token, handler, { onClose, resume = false } = {}) {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    return Promise.reject(new Error("トークンの形が正しくありません。WHEEL の端末に出た文字列を、そのまま貼り付けてください。"));
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [SUBPROTOCOL, `bearer.${token}`, ...(resume ? [RESUME_PROTO] : [])]);
    ws.binaryType = "arraybuffer";
    let opened = false;
    let ended = false;
    let heard = false;
    let watch = null;
    const asked = new Map(); // request id -> AbortController
    const openTimer = setTimeout(() => {
      ws.close();
    }, OPEN_TIMEOUT_MS);
    const end = (ev) => {
      clearInterval(watch);
      if (!ended) {
        ended = true;
        onClose?.(ev, ws);
      }
    };
    // Counts silent intervals, not time: after the computer has slept, messages that are already
    // here must not be taken for silence.
    const listen = (pingMs) => {
      heard = true;
      if (watch || ended || !(pingMs > 0)) {
        return;
      }
      let silent = 0;
      watch = setInterval(() => {
        silent = heard ? 0 : silent + 1;
        heard = false;
        if (silent >= 2) {
          end({ code: SILENT_CODE, reason: "" });
          ws.close(SILENT_CODE);
        }
      }, pingMs);
    };
    ws.onopen = () => {
      clearTimeout(openTimer);
      opened = true;
      resolve(ws);
    };
    ws.onclose = (ev) => {
      clearTimeout(openTimer);
      if (opened) {
        end(ev);
      }
      else {
        reject(new Error(`接続できませんでした（relay refused、コード ${ev.code}）。別の署名ページが開いていないか、トークンが正しいか確かめてください。前の接続が切れた直後のときは、30秒ほど待って、もう一度「接続」を押してください。`));
      }
    };
    ws.onmessage = async (ev) => {
      if (typeof ev.data === "string") {
        try {
          const m = JSON.parse(ev.data);
          if (m.cancel) {
            asked.get(m.cancel)?.abort();
          }
          else {
            listen(m.ping_ms);
          }
        }
        catch {
          // not a message for this page
        }
        return;
      }
      if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 9) {
        return;
      }
      const m = new Uint8Array(ev.data);
      const id = readU32(m, 0);
      const stop = new AbortController();
      asked.set(id, stop);
      let reply;
      try {
        reply = await handler.handleFrame(m.subarray(4), stop.signal);
      }
      catch {
        reply = FAILURE;
      }
      asked.delete(id);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(concat(u32(id), reply));
      }
    };
  });
}
