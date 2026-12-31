/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * A key for one run. The person logs in once, with their own key in the browser. WHEEL then
 * registers this key on the remote host and uses it for the rest of the run, so that the run reaches its
 * end while the browser and the PC of the person are off. When the run has ended the key is taken off.
 *
 * The private half exists only in the memory of this process: it is never written to a file, a log or an
 * answer. ssh reaches it through a private UNIX socket that speaks the ssh-agent protocol and only signs
 * logins. After a restart of WHEEL it is gone, and the person has to log in again.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  FAILURE_FRAME, FrameParser, SSH_AGENTC_REQUEST_IDENTITIES, SSH_AGENTC_SIGN_REQUEST,
  SSH_AGENT_IDENTITIES_ANSWER, SSH_AGENT_SIGN_RESPONSE, fingerprint, frame,
} from "./protocol.mjs";
import { concat, parseSignRequest, sshString, u32 } from "./sshwire.mjs";

const TYPE = "ssh-ed25519";
const NAME = /^[\w.-]{1,64}$/;

/**
 * @param {object} o
 * @param {string} o.name - shown in authorized_keys, e.g. "wheel-run-3f2a"
 * @param {string} [o.baseDir] - parent of the private directory of the socket
 */
export async function createRunKey({ name, baseDir = os.tmpdir() }) {
  if (!NAME.test(name))
    throw new Error("the name of a run key may only have letters, digits, dots, hyphens and underscores");
  const pair = crypto.generateKeyPairSync("ed25519");
  let secret = pair.privateKey;
  const blob = Buffer.from(concat(sshString(TYPE), sshString(Buffer.from(pair.publicKey.export({ format: "jwk" }).x, "base64url"))));

  function answer(request) {
    if (secret && request[4] === SSH_AGENTC_REQUEST_IDENTITIES)
      return frame(SSH_AGENT_IDENTITIES_ANSWER, Buffer.from(concat(u32(1), sshString(blob), sshString(name))));
    if (secret && request[4] === SSH_AGENTC_SIGN_REQUEST) {
      const { key, data, service } = parseSignRequest(request);
      // a login and nothing else
      if (service === "ssh-connection" && blob.equals(key)) {
        const signature = concat(sshString(TYPE), sshString(crypto.sign(null, data, secret)));
        return frame(SSH_AGENT_SIGN_RESPONSE, Buffer.from(sshString(signature)));
      }
    }
    return FAILURE_FRAME;
  }

  const dir = fs.mkdtempSync(path.join(baseDir, "wheel-run-key-"));
  fs.chmodSync(dir, 0o700);
  const socketPath = path.join(dir, "agent.sock");
  const open = new Set();
  const server = net.createServer((conn) => {
    const parser = new FrameParser();
    open.add(conn);
    conn.on("error", () => {});
    conn.on("close", () => open.delete(conn));
    conn.on("data", (chunk) => {
      try {
        for (const request of parser.push(chunk)) conn.write(answer(request));
      }
      catch {
        conn.destroy();
      }
    });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    fs.chmodSync(socketPath, 0o600);
  }
  catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  return {
    name,
    dir,
    socketPath,
    fingerprint: fingerprint(blob),
    publicKey: `${TYPE} ${blob.toString("base64")}`,
    /** forget the key; safe to call twice */
    close() {
      secret = null;
      for (const conn of open) conn.destroy();
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const KEY = /^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/;
// one change of the file at a time, also when several runs start or end together. The shell makes the lock
// itself (set -C: only if there is none): the mkdir of Ubuntu 26.04 can report success to two at once
const locked = (dir, body) => `(umask 077; d=${dir}; f=$d/authorized_keys; mkdir -p "$d" || exit 1
[ -w "$d" ] || { echo "$d cannot be written" >&2; exit 1; }
n=0; until (set -C; : > "$d/.wheel-lock") 2>/dev/null; do n=$((n+1)); [ $n -ge 20 ] && { echo "authorized_keys is locked" >&2; exit 1; }; sleep 1; done
trap "rm -f \\"$d/.wheel-lock\\"" EXIT
${body}
)`;

function check({ publicKey, name }) {
  if (!KEY.test(publicKey) || !NAME.test(name))
    throw new Error("not a run key");
}

/**
 * sh commands that register the key. It can only be used from where this command comes from, until
 * the given time, and not for forwarding or terminals. Without a time limit it is not registered.
 * @param {object} key - from createRunKey
 * @param {number} untilMs - ms since 1970
 * @param {string} [dir] - as a word for sh
 */
export function registerCommand(key, untilMs, dir = "\"$HOME/.ssh\"") {
  check(key);
  const s = Math.floor(untilMs / 1000);
  if (!Number.isSafeInteger(s) || s <= 0)
    throw new Error("a run key needs an end");
  return locked(dir, `t=$(date -d @${s} +%Y%m%d%H%M%S 2>/dev/null || date -r ${s} +%Y%m%d%H%M%S) || exit 1
c=\${SSH_CONNECTION%% *}; [ -n "$c" ] && [ \${#t} -eq 14 ] || exit 1
[ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ] && echo >> "$f"
printf "restrict,from=\\"%s\\",expiry-time=\\"%s\\" %s\\n" "$c" "$t" "${key.publicKey} ${key.name}" >> "$f"`);
}

/** sh commands that take exactly this key off again and leave every other line as it is */
export function removeCommand(key, dir = "\"$HOME/.ssh\"") {
  check(key);
  return locked(dir, `[ -e "$f" ] || exit 0
grep -vF "${key.publicKey}" "$f" > "$d/.wheel-new"; [ $? -le 1 ] || { rm -f "$d/.wheel-new"; exit 1; }
cat "$d/.wheel-new" > "$f" && rm -f "$d/.wheel-new"`);
}
