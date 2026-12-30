/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * WHEEL logs in to remote hosts with an SSH key only. It never asks the browser for a
 * password or passphrase, accepts none from a client and keeps none.
 *
 * Applies to every ssh connection WHEEL opens (runs, remote file browser, connection test),
 * with or without the MCP endpoint. Where WHEEL used to ask, the login fails at once with a
 * message that tells the user what to do. The same holds for the JWT server passphrase of Gfarm.
 */
import { execFile } from "node:child_process";
import { emitAll } from "../handlers/commUtils.js";
import { getLogger } from "../logSettings.js";
import { sshFailureKind, sshFailureText } from "./collab_core/remoteAnswers.js";
import { assertHostText, HOST_TEXT_REFUSED } from "./hostText.js";
import { agentRelayHint, agentRelayStatus } from "../agent_relay/mount.js";

export const KEY_LOGIN_REQUIRED = "SSH_KEY_LOGIN_REQUIRED";
const SECRET_FIELDS = ["password", "passphrase"];

function failure(message) {
  const err = new Error(message);
  err.code = KEY_LOGIN_REQUIRED;
  return err;
}

function advice(name, hostinfo) {
  if (!agentRelayStatus().enabled) {
    return "WHEEL keeps no key. Start it with WHEEL_AGENT_RELAY=1 to use the signer page of your browser, "
      + "or with your own ssh-agent that holds the key (ssh-add), then try again.";
  }
  return `Open the signer page (/signer/), connect it, check that its public key is registered on ${name}, then try again.${agentRelayHint(hostinfo)}`;
}

const REASONS = {
  password: (name)=>{ return `${name} did not accept an SSH key, and WHEEL does not ask for a password.`; },
  passphrase: (name)=>{ return `the key file for ${name} is protected by a passphrase, and WHEEL does not ask for it.`; }
};

/**the error shown where WHEEL used to open its password / passphrase dialog */
function keyLoginRequired(kind, hostinfo) {
  const name = JSON.stringify(String(hostinfo?.name || hostinfo?.host || "the remote host"));
  return failure(`ssh connection failed: ${REASONS[kind](name)} ${advice(name, hostinfo)}`);
}

/**with the MCP endpoint on: only a key already in the agent, no key file or extra ssh options */
export function agentKeyRequired(hostinfo) {
  const name = JSON.stringify(String(hostinfo?.name || hostinfo?.host || "the remote host"));
  return failure(`ssh connection failed: use a preloaded SSH agent for ${name}. Remove the private key file, password, passphrase and extra ssh options from its settings. ${advice(name, hostinfo)}`);
}

/**
 * Gfarm, the HPCI shared storage: its JWT server knows the user by a passphrase that only starts
 * jwt-agent. The user starts jwt-agent on the remote host, as the HPCI login manual (OAuth, 3.5)
 * describes, and WHEEL never sees the passphrase.
 */
export function requireGfarmAgent(hostinfo) {
  const name = JSON.stringify(String(hostinfo?.name || hostinfo?.host || "the remote host"));
  throw failure(`Gfarm: jwt-agent is not running on ${name}, and WHEEL does not ask for its passphrase. Log in to ${name}, start jwt-agent there, then try again.`);
}

export function hasSecret(host) {
  return SECRET_FIELDS.some((key)=>{
    return host?.[key] !== undefined;
  });
}

/**a copy for the browser; a value written into remotehost.json by hand is never sent */
export function withoutSecrets(host) {
  if (!hasSecret(host)) {
    return host;
  }
  const copy = { ...host };
  for (const key of SECRET_FIELDS) {
    delete copy[key];
  }
  return copy;
}

/**true when ssh could not read the key file without asking for its passphrase */
function isLocked(keyFile) {
  return new Promise((resolve)=>{
    execFile("ssh-keygen", ["-y", "-P", "", "-f", keyFile], { timeout: 10000 }, (err)=>{
      resolve(Boolean(err));
    });
  });
}

/**
 * settings for ssh-client-wrapper that can only log in with a key
 * @param {object} host - remote host settings; not modified
 * @param {boolean} [verbose] - ssh's own debug output instead of the host's extra options, as in WHEEL
 * @returns {Promise<object>} - a copy
 */
export async function keyOnly(host, verbose) {
  if (hasSecret(host)) {
    const name = JSON.stringify(String(host.name || host.host));
    throw failure(`ssh connection failed: the settings of ${name} contain a password or passphrase, and WHEEL does not use it. Remove it from the settings. ${advice(name, host)}`);
  }
  assertHostText(host);
  const settings = { ...host };
  settings.sshOpt = ["-oPasswordAuthentication=no", "-oKbdInteractiveAuthentication=no", ...(verbose ? ["-vvv"] : host.sshOpt ?? [])]; //ssh uses the first value of an option
  //ssh-client-wrapper would run ssh-add on the key file and wait 60 s at its passphrase question,
  //which it does not recognize. ssh itself finds the key in the agent when it is registered there.
  if (typeof host.keyFile === "string" && host.keyFile !== "" && await isLocked(host.keyFile)) {
    settings.useAgent = false;
  }
  //ssh-client-wrapper calls these when it sees a prompt. Throw synchronously: it ignores the
  //rejection of a password callback, and the login would hang until its timeout.
  for (const kind of SECRET_FIELDS) {
    settings[kind] = ()=>{
      throw keyLoginRequired(kind, settings);
    };
  }
  return settings;
}

/**
 * @param {Error} err - error of a failed login
 * @param {object} hostinfo - settings used for it
 * @returns {Error|null} - what to tell the user when only a password or passphrase could have helped
 */
export function loginRefused(err, hostinfo) {
  if ([KEY_LOGIN_REQUIRED, HOST_TEXT_REFUSED].includes(err?.code)) {
    return err;
  }
  return err?.message === "Permission denied" ? keyLoginRequired("password", hostinfo) : null;
}

/**
 * collect what ssh prints during the login. ssh-client-wrapper keeps only the last piece, so
 * "Connection refused" and an unknown host key both ended as "can not connect within 10 sec"
 * @param {object} ssh - a new SshClientWrapper
 * @returns {{failure: (err: Error, hint: string)=>Error}} - failure: with a fixed text for a known kind;
 *   hint (state of the signer page) only where that can be the cause
 */
export function watchLogin(ssh) {
  let seen = "";
  let pty = ssh?.hostInfo?.masterPty ?? null;
  if (ssh?.hostInfo) {
    Object.defineProperty(ssh.hostInfo, "masterPty", {
      configurable: true,
      enumerable: true,
      get: ()=>{ return pty; },
      set: (next)=>{
        if (next && next !== pty)
          next.onData((data)=>{
            seen = (seen + data).slice(-8000);
          });
        pty = next;
      }
    });
  }
  return {
    failure(err, hint) {
      const kind = sshFailureKind(seen) ?? sshFailureKind(err?.message);
      if (!kind)
        return new Error("ssh connection failed due to unknown reason" + hint);
      return Object.assign(new Error(sshFailureText(kind) + (kind === "timeout" ? hint : "")), { code: "SSH_LOGIN_FAILED" });
    }
  };
}

/**end the login shell of a failed attempt; it may still wait at ssh's prompt */
export function closeLogin(ssh) {
  try {
    ssh?.hostInfo?.masterPty?.kill();
  } catch {
    //already gone
  }
}

/**
 * tell the page that pressed "test" why it failed, on its screen and in wheel.log
 * @returns {object} - the reply for the page
 */
export function reportRefusedTest(clientID, err) {
  const message = `connection test failed: ${err.message}`;
  getLogger().error(message);
  emitAll(clientID, "logERR", message);
  return { code: err.code, message: err.message };
}
