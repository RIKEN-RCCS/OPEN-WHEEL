/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Reads an existing OpenSSH private key file (what ssh-keygen writes, "openssh-key-v1") inside the
 * page. The file never leaves the browser: its text is parsed here, the secret numbers go into
 * WebCrypto as NON-EXTRACTABLE keys, and only those keys are kept.
 *
 * Supported: Ed25519, ECDSA (nistp256/384/521), RSA; without a passphrase, or with one
 * (bcrypt + aes256-ctr, the default of ssh-keygen). Anything else is refused with a reason.
 */
import { bytesEqual, latin1, readString, readU32 } from "./sshwire.mjs";
import { bcryptPbkdf } from "./bcrypt_pbkdf.mjs";

const MAGIC = "openssh-key-v1\0";
const ARMOR = /-----BEGIN OPENSSH PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END OPENSSH PRIVATE KEY-----/;
const MAX_FILE = 64 * 1024;
const MAX_ROUNDS = 1024; // a hostile file must not keep the page busy for hours
const CURVES = { nistp256: ["P-256", 32], nistp384: ["P-384", 48], nistp521: ["P-521", 66] };
/** PKCS#8 header of an Ed25519 key: the 32-byte seed follows */
const ED25519_PKCS8 = [0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20];

/** what went wrong; code: "passphrase" (one is needed), "wrong" (it does not fit), "format" */
export class KeyFileError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const unreadable = (why) => {
  return new KeyFileError("format", why);
};
const NOT_A_KEY = "OpenSSH 形式の秘密鍵ではありません。.pub の付かないほうのファイル（例：id_ed25519）を選んでください。";
const BROKEN = "鍵ファイルを読めませんでした。ファイルが途中で切れているか、壊れています。";

const b64url = (bytes) => {
  return btoa(latin1(bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
/**
 * an SSH mpint as a big-endian number of exactly len bytes (len 0: as short as possible)
 * @param b
 * @param len
 */
function magnitude(b, len = 0) {
  let i = 0;
  while (i < b.length && b[i] === 0) {
    i++;
  }
  const m = b.subarray(i);
  if (len && m.length > len) {
    throw unreadable(BROKEN);
  }
  const out = new Uint8Array(Math.max(len, m.length));
  out.set(m, out.length - m.length);
  return out;
}
const toBig = (b) => {
  let hex = "0";
  for (const c of b) {
    hex += c.toString(16).padStart(2, "0");
  }
  return BigInt(`0x${hex}`);
};
const fromBig = (n) => {
  const hex = n.toString(16);
  return Uint8Array.from((hex.length % 2 ? `0${hex}` : hex).match(/../g), (h) => {
    return parseInt(h, 16);
  });
};

/** a cursor over SSH strings */
class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.off = 0;
  }

  string() {
    const [s, next] = readString(this.bytes, this.off);
    this.off = next;
    return s;
  }

  number() {
    const n = readU32(this.bytes, this.off);
    this.off += 4;
    return n;
  }
}

/**
 * The secret part, as plain bytes
 * @param r
 * @param cipher
 * @param kdf
 * @param options
 * @param passphrase
 */
async function decrypt(r, cipher, kdf, options, passphrase) {
  const secret = r.string();
  if (cipher === "none") {
    return secret.slice();
  }
  if (cipher !== "aes256-ctr" || kdf !== "bcrypt") {
    throw unreadable(`この鍵ファイルの暗号の方式（${cipher}）には、対応していません。`);
  }
  if (!passphrase) {
    throw new KeyFileError("passphrase", "この鍵には、パスフレーズが付いています。パスフレーズを入れて「読み込む」を押してください。");
  }
  const o = new Reader(options);
  const salt = o.string();
  const rounds = o.number();
  if (rounds > MAX_ROUNDS) {
    throw unreadable("この鍵ファイルは、パスフレーズの計算の回数が多すぎるため、読み込めません。");
  }
  const pass = new TextEncoder().encode(passphrase);
  const derived = await bcryptPbkdf(pass, salt, 48, rounds);
  const key = await crypto.subtle.importKey("raw", derived.subarray(0, 32), "AES-CTR", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-CTR", counter: derived.slice(32), length: 128 }, key, secret);
  pass.fill(0);
  derived.fill(0);
  return new Uint8Array(plain);
}

/**
 * the WebCrypto keys of the secret part: [alg, CryptoKey for every hash the type needs]
 * @param r
 * @param type
 */
async function importSecret(r, type) {
  const put = (format, data, alg) => {
    return crypto.subtle.importKey(format, data, alg, false, ["sign"]);
  };
  if (type === "ssh-ed25519") {
    r.string(); // public key
    const pkcs8 = new Uint8Array([...ED25519_PKCS8, ...r.string().subarray(0, 32)]);
    try {
      return ["ed25519", await put("pkcs8", pkcs8, { name: "Ed25519" })];
    }
    catch {
      throw unreadable("このブラウザーは、Ed25519 の鍵に対応していません。ブラウザーを新しくしてください。");
    }
    finally {
      pkcs8.fill(0);
    }
  }
  const curve = CURVES[type.replace("ecdsa-sha2-", "")];
  if (curve) {
    const [crv, size] = curve;
    r.string(); // curve name
    const point = r.string();
    const d = magnitude(r.string(), size);
    const jwk = { kty: "EC", crv, x: b64url(point.subarray(1, 1 + size)), y: b64url(point.subarray(1 + size)), d: b64url(d) };
    return [`ecdsa-p${crv.slice(2)}`, await put("jwk", jwk, { name: "ECDSA", namedCurve: crv })];
  }
  if (type === "ssh-rsa") {
    const [n, e, d, qi, p, q] = Array.from({ length: 6 }, () => {
      return magnitude(r.string());
    });
    const [D, P, Q] = [d, p, q].map(toBig);
    if (P < 2n || Q < 2n) {
      throw unreadable(BROKEN);
    }
    // JWK wants every RSA number as short as possible: Chromium refuses leading zero bytes
    const jwk = {
      kty: "RSA", n: b64url(n), e: b64url(e), d: b64url(d), p: b64url(p), q: b64url(q),
      dp: b64url(fromBig(D % (P - 1n))), dq: b64url(fromBig(D % (Q - 1n))), qi: b64url(qi),
    };
    // a WebCrypto RSA key is bound to one hash; ssh asks for SHA-512 or SHA-256
    const [sha512, sha256] = await Promise.all(["SHA-512", "SHA-256"].map((hash) => {
      return put("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash });
    }));
    return ["rsa", { sha512, sha256 }];
  }
  throw unreadable(`この種類の鍵（${type}）には、対応していません。Ed25519、ECDSA、RSA の鍵を使えます。`);
}

/**
 * @param {string} text        the content of the private key file
 * @param {string} passphrase  "" when there is none
 * @returns {Promise<{alg: string, privateKey: object, blob: Uint8Array}>}
 */
export async function readKeyFile(text, passphrase = "") {
  const m = text.length <= MAX_FILE && ARMOR.exec(text);
  if (!m) {
    if (/-----BEGIN (RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(text)) {
      throw unreadable("古い形式（PEM）の鍵です。鍵の写しを作り、その写しに ssh-keygen -p を使うと、読み込める形式に変わります。");
    }
    throw unreadable(NOT_A_KEY);
  }
  let plain;
  try {
    const all = Uint8Array.from(atob(m[1].replace(/\s+/g, "")), (c) => {
      return c.charCodeAt(0);
    });
    if (latin1(all.subarray(0, MAGIC.length)) !== MAGIC) {
      throw unreadable(NOT_A_KEY);
    }
    const r = new Reader(all.subarray(MAGIC.length));
    const cipher = latin1(r.string());
    const kdf = latin1(r.string());
    const options = r.string();
    if (r.number() !== 1) {
      throw unreadable("鍵が 2 つ以上入ったファイルには、対応していません。");
    }
    const blob = r.string().slice();
    plain = await decrypt(r, cipher, kdf, options, passphrase);
    const s = new Reader(plain);
    if (s.number() !== s.number()) { // the same random number twice: the passphrase fits
      throw cipher === "none" ? unreadable(BROKEN) : new KeyFileError("wrong", "パスフレーズが違います。もう一度入れてください。");
    }
    const type = latin1(s.string());
    if (!bytesEqual(new TextEncoder().encode(type), readString(blob, 0)[0])) {
      throw unreadable(BROKEN);
    }
    const [alg, privateKey] = await importSecret(s, type);
    return { alg, privateKey, blob };
  }
  catch (err) {
    throw err instanceof KeyFileError ? err : unreadable(BROKEN);
  }
  finally {
    plain?.fill(0);
  }
}
