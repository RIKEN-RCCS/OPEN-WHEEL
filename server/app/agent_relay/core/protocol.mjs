/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * ssh-agent wire protocol helpers (draft-miller-ssh-agent), only what the relay needs.
 * A frame is: uint32 length | byte type | payload (length counts type + payload).
 *
 * Relay wire format over the WebSocket (binary messages): uint32 request id | agent frame.
 */
import crypto from "node:crypto";

import {
  SSH_AGENT_FAILURE,
  SSH_AGENTC_REQUEST_IDENTITIES,
  SSH_AGENT_IDENTITIES_ANSWER,
  SSH_AGENTC_SIGN_REQUEST,
  SSH_AGENT_SIGN_RESPONSE,
  parseSignRequest,
} from "./sshwire.mjs";

export {
  SSH_AGENT_FAILURE,
  SSH_AGENTC_REQUEST_IDENTITIES,
  SSH_AGENT_IDENTITIES_ANSWER,
  SSH_AGENTC_SIGN_REQUEST,
  SSH_AGENT_SIGN_RESPONSE,
};

/** request type -> reply types a well-behaved agent may answer with */
export const ALLOWED = new Map([
  [SSH_AGENTC_REQUEST_IDENTITIES, [SSH_AGENT_IDENTITIES_ANSWER, SSH_AGENT_FAILURE]],
  [SSH_AGENTC_SIGN_REQUEST, [SSH_AGENT_SIGN_RESPONSE, SSH_AGENT_FAILURE]],
]);

/** OpenSSH's AGENT_MAX_LEN */
export const MAX_FRAME = 256 * 1024;

const NAMES = {
  1: "REQUEST_RSA_IDENTITIES(v1)",
  5: "FAILURE",
  6: "SUCCESS",
  9: "REMOVE_ALL_RSA_IDENTITIES(v1)",
  11: "REQUEST_IDENTITIES",
  12: "IDENTITIES_ANSWER",
  13: "SIGN_REQUEST",
  14: "SIGN_RESPONSE",
  17: "ADD_IDENTITY",
  18: "REMOVE_IDENTITY",
  19: "REMOVE_ALL_IDENTITIES",
  20: "ADD_SMARTCARD_KEY",
  21: "REMOVE_SMARTCARD_KEY",
  22: "LOCK",
  23: "UNLOCK",
  25: "ADD_ID_CONSTRAINED",
  26: "ADD_SMARTCARD_KEY_CONSTRAINED",
  27: "EXTENSION",
  28: "EXTENSION_FAILURE",
};

/**
 *
 * @param t
 */
export function typeName(t) {
  return NAMES[t] || `UNKNOWN(${t})`;
}

/**
 *
 * @param type
 * @param payload
 */
export function frame(type, payload = Buffer.alloc(0)) {
  const b = Buffer.alloc(5 + payload.length);
  b.writeUInt32BE(1 + payload.length, 0);
  b[4] = type;
  payload.copy(b, 5);
  return b;
}

export const FAILURE_FRAME = frame(SSH_AGENT_FAILURE);

/**
 * Incremental frame splitter for a byte stream. push() returns complete frames;
 * throws on a frame that is empty or larger than MAX_FRAME.
 */
export class FrameParser {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0);
      if (len < 1 || len > MAX_FRAME) {
        throw new Error(`bad agent frame length ${len}`);
      }
      if (this.buf.length < 4 + len) {
        break;
      }
      out.push(this.buf.subarray(0, 4 + len));
      this.buf = this.buf.subarray(4 + len);
    }
    return out;
  }
}

/**
 * check a buffer is exactly one agent frame; returns its type or -1
 * @param b
 */
export function frameType(b) {
  if (!Buffer.isBuffer(b) || b.length < 5 || b.length > 4 + MAX_FRAME) {
    return -1;
  }
  return b.readUInt32BE(0) === b.length - 4 ? b[4] : -1;
}

/**
 *
 * @param keyBlob
 */
export function fingerprint(keyBlob) {
  return `SHA256:${crypto.createHash("sha256").update(keyBlob).digest("base64").replace(/=+$/, "")}`;
}

/**
 * Describe a SIGN_REQUEST frame for logs/confirmation without exposing the data:
 * key fingerprint and type, data length, flags, and - when the data is an SSH
 * userauth request (RFC 4252 s7) - the remote user name and service.
 * @param f
 */
export function describeSign(f) {
  try {
    const r = parseSignRequest(f);
    const info = { fp: fingerprint(r.key), key_type: r.keyType, data_len: r.data.length, flags: r.flags };
    if (r.user !== undefined) {
      info.user = r.user;
      info.service = r.service;
    }
    return info;
  }
  catch {
    return { malformed: true };
  }
}

/**
 * number of keys in an IDENTITIES_ANSWER frame, or undefined
 * @param f
 */
export function identityCount(f) {
  return frameType(f) === SSH_AGENT_IDENTITIES_ANSWER && f.length >= 9 ? f.readUInt32BE(5) : undefined;
}

/**
 *
 * @param id
 * @param f
 */
export function wrap(id, f) {
  const b = Buffer.alloc(4 + f.length);
  b.writeUInt32BE(id >>> 0, 0);
  f.copy(b, 4);
  return b;
}

/**
 *
 * @param msg
 */
export function unwrap(msg) {
  const b = Buffer.isBuffer(msg) ? msg : Buffer.from(msg);
  if (b.length < 9) {
    return null;
  }
  return { id: b.readUInt32BE(0), frame: b.subarray(4) };
}
