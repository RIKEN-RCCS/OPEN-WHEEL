/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * A run that reaches its end while the browser and the PC of the person are off.
 *
 * On for every remote host while the signer page is in use (WHEEL_AGENT_RELAY=1).
 * WHEEL_RUN_KEY=<name of a remote host>[,<name>...]   only on these hosts
 * WHEEL_RUN_KEY=none       on no host. For places whose rules do not allow that a program registers a key.
 * WHEEL_RUN_KEY_HOURS=168  the longest time a key may be used, also when WHEEL itself has died
 *
 * The person logs in as always. With that login WHEEL registers a key of its own (core/run_key.mjs), tries
 * it, and only then lets the run use it. If anything fails, the run goes on with the login of the person,
 * who is told to keep the signer page open.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { getLogger, notifyUser } from "../logSettings.js";
import { createRunKey, registerCommand, removeCommand } from "./core/run_key.mjs";

const inUse = new WeakMap(); //ssh-client-wrapper of a project -> {key, own, before, ending}
const dirs = new Set(); //left behind if WHEEL is stopped during a run
process.on("exit", ()=>{
  for (const dir of dirs)
    fs.rmSync(dir, { recursive: true, force: true });
});

const wanted = (name)=>{
  if (!process.env.WHEEL_RUN_KEY)
    return process.env.WHEEL_AGENT_RELAY === "1";
  return process.env.WHEEL_RUN_KEY.split(",").map((s)=>{
    return s.trim();
  })
    .filter(Boolean)
    .includes(name);
};

function endTime() {
  const hours = Number(process.env.WHEEL_RUN_KEY_HOURS || 168);
  if (!(hours > 0))
    throw new Error("WHEEL_RUN_KEY_HOURS must be a number of hours");
  return Date.now() + hours * 3600 * 1000;
}

/**
 * ssh-client-wrapper remembers the agent it used first and prefers it to identityAgent: forget that one
 * @param {object} hostInfo - settings of a connection
 * @param {object} login - {identityAgent, ControlPersistDir} to use from now on
 * @returns {object} - hostInfo
 */
function switchLogin(hostInfo, login) {
  delete hostInfo.managedAgentSock;
  delete hostInfo._agentEnsuredAt;
  return Object.assign(hostInfo, login);
}

async function remote(ssh, command) {
  const { rt, output } = await ssh.execAndGetOutput(command, 60);
  if (rt !== 0)
    throw new Error(`the remote host answered ${rt}: ${output.slice(-2).join(" ")
      .slice(0, 300)}`);
}

/**
 * let the rest of this run log in with a key of its own
 * @param {string} projectRootDir - project whose run is about to start
 * @param {object} hostinfo - remote host setting
 * @param {object} ssh - the connection the person has just logged in with
 * @returns {Promise<boolean>} - true: the run no longer needs the person
 */
export async function useRunKey(projectRootDir, hostinfo, ssh) {
  if (!wanted(hostinfo.name))
    return false;
  await inUse.get(ssh)?.ending;
  if (inUse.has(ssh))
    return true;

  let key;
  let own;
  let registered = false;
  try {
    const until = endTime();
    //the socket of the ssh master is put next to the one of the key: its path may have 104 bytes at most
    key = await createRunKey({ name: `wheel-run-${crypto.randomBytes(4).toString("hex")}`, baseDir: os.tmpdir().length > 16 ? "/tmp" : os.tmpdir() });
    dirs.add(key.dir);
    const settings = { identityAgent: key.socketPath, ControlPersistDir: key.dir };
    registered = true; //an answer that got lost may still have written the line
    await remote(ssh, registerCommand(key, until));
    own = new ssh.constructor(switchLogin({ ...ssh.hostInfo }, settings));
    if (!await own.canConnect(60))
      throw new Error("the remote host does not accept the registered key");
    const before = { identityAgent: ssh.hostInfo.identityAgent, ControlPersistDir: ssh.hostInfo.ControlPersistDir };
    switchLogin(ssh.hostInfo, settings);
    inUse.set(ssh, { key, own, before, ending: null });
  } catch (err) {
    if (registered)
      await remote(ssh, removeCommand(key)).catch((e)=>{
        getLogger(projectRootDir).warn(`the key ${key.name} may still be registered on ${hostinfo.name}`, e);
      });
    await own?.disconnect().catch(()=>{});
    forget(key);
    getLogger(projectRootDir).warn(`no key of its own for this run on ${hostinfo.name}:`, err);
    notifyUser(projectRootDir, `${hostinfo.name}: この実行が終わるまで、鍵のページを開いたままにしてください（実行用の鍵を登録できませんでした）`);
    return false;
  }

  //whoever closes the connection also takes the key off
  const disconnect = ssh.disconnect;
  ssh.disconnect = async function () {
    await endRunKey(projectRootDir, ssh);
    ssh.disconnect = disconnect;
    return ssh.disconnect();
  };
  getLogger(projectRootDir).info(`${hostinfo.name}: this run uses the key ${key.name} (${key.fingerprint}), the browser can be closed`);
  return true;
}

/**
 * A copy from one remote host straight to another logs in to the second one with the forwarded agent of
 * the person. The key of a run cannot be forwarded, so this one step still needs the signer page.
 * @param {object} ssh - connection of a run
 * @returns {object} - ssh, or the same host with the login of the person
 */
export function loginOfPerson(ssh) {
  const entry = inUse.get(ssh);
  return entry ? new ssh.constructor(switchLogin({ ...ssh.hostInfo }, entry.before)) : ssh;
}

function forget(key) {
  if (!key)
    return;
  key.close();
  dirs.delete(key.dir);
}

/**
 * take the key of a run off the remote host and forget it; the connection is the one of the person again
 * @param {string} projectRootDir - project whose run has ended
 * @param {object} ssh - connection given to useRunKey. Without a key nothing is done
 */
export function endRunKey(projectRootDir, ssh) {
  const entry = inUse.get(ssh);
  if (!entry)
    return Promise.resolve();
  entry.ending ??= (async ()=>{
    try {
      await remote(ssh, removeCommand(entry.key));
    } catch (err) {
      getLogger(projectRootDir).warn(`could not take the key ${entry.key.name} off ${ssh.hostInfo.host}. Nobody can use it any more; the line in ~/.ssh/authorized_keys can be deleted`, err);
    }
    switchLogin(ssh.hostInfo, entry.before);
    await entry.own.disconnect().catch(()=>{});
    forget(entry.key);
    inUse.delete(ssh);
  })();
  return entry.ending;
}
