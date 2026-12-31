/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { remoteHost } from "../db/db.js";
import { getLogger } from "../logSettings.js";
import { connectionPolicy } from "./collab_core/connectionPolicy.js";
import { assertHostText } from "./hostText.js";
import { agentKeyRequired, loginRefused } from "./keyLogin.js";

export const access = connectionPolicy((id)=>{
  return remoteHost.get(id);
}, (entry)=>{
  return getLogger().info("ssh-access " + JSON.stringify(entry));
});

let enabled = false;
export function enableAccessChecks() {
  enabled = true;
}

export function checkedReuse(id, ssh) {
  return enabled ? access.reuse(id, ssh) : ssh;
}

export async function checkedConnection(host, cached, drop, open) {
  if (!enabled)
    return cached() ?? open(host);
  const grant = access.requireGrant(host);
  const previous = cached();
  if (previous) {
    try {
      return access.reuse(host.id, previous);
    } catch {
      //Re-authorizing a host never revives its previous SSH client.
      drop();
      if (!await access.disconnect(host.id, previous)) {
        const error = new Error("Could not close the previous SSH connection. Check the remote session before retrying.");
        error.code = "SSH_DISCONNECT_FAILED";
        throw error;
      }
      access.requireCurrent(host.id, grant);
    }
  }
  return access.connect(host, (settings)=>{
    return open(noninteractive(settings));
  });
}

//Only use the server's existing agent. A keyFile would make this wrapper
//run ssh-add and enable forwarding. Do not silently substitute a different key.
export function unsupportedSsh(host) {
  return Boolean(host.noStrictHostKeyChecking || host.keyFile || host.prependCmd || host.sshOpt || host.sshopt
    || host.identityAgent || host.managedAgentSock || host.useAgent !== undefined
    || "password" in host || "passphrase" in host);
}

//WHEEL stores readyTimeout in ms. The wrapper watchdog takes whole seconds.
//The default is as long as in sshManager.js: the login may wait for a person on the signer page,
//which asks for up to 60 s (WHEEL_AGENT_RELAY_REQUEST_TIMEOUT).
export function sshTimeout(settings) {
  const ms = settings.readyTimeout;
  return Number.isFinite(ms) && ms > 0 ? Math.min(120, Math.ceil(ms / 1000)) : 120;
}

export function noninteractive(settings) {
  if (unsupportedSsh(settings))
    throw agentKeyRequired(settings);
  assertHostText(settings);
  settings.sshOpt = ["-oStrictHostKeyChecking=yes", "-oBatchMode=yes", "-oPreferredAuthentications=publickey", "-oIdentityFile=none", "-oForwardAgent=no"];
  //ssh uses this up to the key exchange, not while a person answers: a host that is silent still fails early
  if (!(settings.readyTimeout > 0))
    settings.sshOpt.push("-oConnectTimeout=10");
  return settings;
}

//The remote-host screen also opens short-lived connections outside the pool.
export function accessChecksEnabled() {
  return enabled;
}

//Returns "success", "error", or the error to show when only a password or passphrase
//could have helped. Its text is fixed apart from the saved host name.
export async function testRegisteredHost(host, Client) {
  let client;
  const close = async ()=>{
    const active = client;
    client = null;
    if (active)
      await active.disconnect();
  };
  try {
    const settings = { ...host };
    for (const key of ["icon", "connectionStatus", "testResult", "loading"])
      delete settings[key];
    if (typeof settings.id !== "string" || !settings.id)
      return "error";
    const saved = remoteHost.get(settings.id);
    //The GUI displays a legacy username as user. Restore only that spelling
    //before comparing, never copy missing or changed values from the database.
    if (saved && !Object.hasOwn(saved, "user") && typeof saved.username === "string"
      && !Object.hasOwn(settings, "username") && settings.user === saved.username) {
      settings.username = settings.user;
      delete settings.user;
    }
    //Such a host can never be allowed on the review page. Say why instead of just "error".
    if (saved && unsupportedSsh(saved))
      return agentKeyRequired(saved);
    const grant = access.requireGrant(settings);
    await access.connect(saved, async (approved)=>{
      client = new Client(noninteractive(approved));
      if (!await client.canConnect(sshTimeout(approved)))
        throw new Error("SSH test failed");
      return { disconnect: close };
    });
    await close();
    //The reviewer may have revoked and reissued access during disconnect.
    access.requireCurrent(settings.id, grant);
    return "success";
  } catch (err) {
    return loginRefused(err, remoteHost.get(host?.id)) ?? "error";
  } finally {
    await close().catch(()=>{});
  }
}
