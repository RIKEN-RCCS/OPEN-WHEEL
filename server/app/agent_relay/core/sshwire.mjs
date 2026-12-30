/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * SSH wire encoding (RFC 4251 s5) shared by Node (protocol.mjs) and the browser signer.
 * Pure ES module on Uint8Array: no Node or DOM APIs, so the relay server can serve it
 * to the page as-is.
 */

export const SSH_AGENT_FAILURE = 5;
export const SSH_AGENTC_REQUEST_IDENTITIES = 11;
export const SSH_AGENT_IDENTITIES_ANSWER = 12;
export const SSH_AGENTC_SIGN_REQUEST = 13;
export const SSH_AGENT_SIGN_RESPONSE = 14;

const enc = new TextEncoder();

/**
 *
 * @param n
 */
export function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0);
  return b;
}

/**
 *
 * @param b
 * @param off
 */
export function readU32(b, off = 0) {
  if (off + 4 > b.length) {
    throw new Error("truncated");
  }
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(off);
}

/**
 *
 * @param {...any} parts
 */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => {
    return n + p.length;
  }, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * SSH "string": uint32 length | bytes (a JS string is UTF-8 encoded)
 * @param x
 */
export function sshString(x) {
  const b = typeof x === "string" ? enc.encode(x) : x;
  return concat(u32(b.length), b);
}

/**
 * SSH "mpint" of an unsigned big-endian magnitude (two's complement, minimal length)
 * @param mag
 */
export function mpint(mag) {
  let i = 0;
  while (i < mag.length && mag[i] === 0) {
    i++;
  }
  const m = mag.subarray(i);
  return sshString(m.length && m[0] & 0x80 ? concat(new Uint8Array([0]), m) : m);
}

/**
 * returns [bytes, nextOffset]; throws "truncated"
 * @param b
 * @param off
 */
export function readString(b, off) {
  const n = readU32(b, off);
  if (off + 4 + n > b.length) {
    throw new Error("truncated");
  }
  return [b.subarray(off + 4, off + 4 + n), off + 4 + n];
}

/**
 * agent frame: uint32 length | byte type | payload
 * @param type
 * @param payload
 */
export function agentFrame(type, payload = new Uint8Array(0)) {
  return concat(u32(1 + payload.length), new Uint8Array([type]), payload);
}

/**
 * type of a buffer holding exactly one agent frame, or -1
 * @param b
 * @param maxFrame
 */
export function agentFrameType(b, maxFrame = 256 * 1024) {
  if (!(b instanceof Uint8Array) || b.length < 5 || b.length > 4 + maxFrame) {
    return -1;
  }
  return readU32(b, 0) === b.length - 4 ? b[4] : -1;
}

/**
 *
 * @param b
 */
export function latin1(b) {
  let s = "";
  for (const c of b) {
    s += String.fromCharCode(c);
  }
  return s;
}

/**
 * Parse a SIGN_REQUEST frame: key blob, data, flags, key type, and - when the data is an
 * SSH userauth request (RFC 4252 s7) - the remote user and service. Throws if malformed.
 * @param f
 */
export function parseSignRequest(f) {
  let off = 5;
  let key, data;
  [key, off] = readString(f, off);
  [data, off] = readString(f, off);
  const flags = off + 4 <= f.length ? readU32(f, off) : 0;
  const [ktype] = readString(key, 0);
  const r = { key, data, flags, keyType: latin1(ktype) };
  try {
    let o = 0;
    [, o] = readString(data, o); // session id
    if (data[o] === 50) { // SSH_MSG_USERAUTH_REQUEST
      let user, service;
      [user, o] = readString(data, o + 1);
      [service, o] = readString(data, o);
      r.user = new TextDecoder().decode(user).slice(0, 64);
      r.service = latin1(service).slice(0, 64);
    }
  }
  catch {
    // not a userauth blob; leave user unset
  }
  return r;
}

/**
 *
 * @param a
 * @param b
 */
export function bytesEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
