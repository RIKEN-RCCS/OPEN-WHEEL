/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { watchLogin } from "../mcp/keyLogin.js";
import { sshTimeout } from "../mcp/connectionAccess.js";
import { accessChecksEnabled } from "../mcp/connectionAccess.js";
import { closeLogin, keyOnly, loginRefused } from "../mcp/keyLogin.js";
import { checkedConnection, checkedReuse } from "../mcp/connectionAccess.js";
import SshClientWrapper from "ssh-client-wrapper";
import { emitAll } from "../handlers/commUtils.js";
import { verboseSsh } from "../db/db.js";
import { agentRelayHint } from "../agent_relay/mount.js";
import { agentRelayForgetOther, agentRelayRoute } from "../agent_relay/mount.js";
import { agentRelayCheckOwner } from "../agent_relay/mount.js";
import { endRunKey } from "../agent_relay/runKeys.js";
import { getLogger } from "../logSettings.js";

const _internal = {
  db: new Map(),
  SshClientWrapper,
  addSsh,
  getSsh,
  hasEntry,
  askPassword,
  emitAll,
  verboseSsh
};

/**
 * check if db contains ssh object for the project
 * @param {string} projectRootDir - project's root path
 * @param {string} id - key string
 * @returns {boolean} -
 */
function hasEntry(projectRootDir, id) {
  if (_internal.db.has(projectRootDir)) {
    return _internal.db.get(projectRootDir).has(id);
  }
  return false;
}
_internal.hasEntry = hasEntry;

/**
 * keep ssh instance and its setting at the time the connection was wstablished
 * @param {string} projectRootDir - project's root path
 * @param {object} hostinfo - one of the ssh connection setting in remotehost json
 * @param {object} ssh -  ssh connection instance
 * @param {boolean} isStorage - whether this host is also used for remote storage component or not
 */
function addSsh(projectRootDir, hostinfo, ssh, isStorage) {
  if (!_internal.db.has(projectRootDir)) {
    _internal.db.set(projectRootDir, new Map());
  }
  _internal.db.get(projectRootDir).set(hostinfo.id, { ssh, hostinfo, isStorage });
}
_internal.addSsh = addSsh;

/**
 * get ssh instance from pool
 * @param {string} projectRootDir - project's root path
 * @param {string} id - id value of hostinfo
 * @returns {object} - ssh instance
 */
function getSsh(projectRootDir, id) {
  agentRelayCheckOwner(_internal.db.get(projectRootDir)?.get(id));
  if (!_internal.hasEntry(projectRootDir, id)) {
    const err = new Error("ssh instance is not registerd for the project");
    err.projectRootDir = projectRootDir;
    err.id = id;
    throw err;
  }
  return checkedReuse(id, _internal.db.get(projectRootDir).get(id).ssh);
}
_internal.getSsh = getSsh;

/**
 * get ssh setting
 * @param {string} projectRootDir - project's root path
 * @param {string} id - id value of hostinfo
 * @returns {object} - hostinfo object for specified ssh connection
 */
function getSshHostinfo(projectRootDir, id) {
  if (!_internal.hasEntry(projectRootDir, id)) {
    const err = new Error("hostinfo is not registerd for the project");
    err.projectRootDir = projectRootDir;
    err.id = id;
    throw err;
  }
  return _internal.db.get(projectRootDir).get(id).hostinfo;
}

/**
 * disconnect ssh and remove existing entry
 * @param {string} projectRootDir - project's root path
 */
function removeSsh(projectRootDir) {
  const target = _internal.db.get(projectRootDir);
  if (!target) {
    return;
  }
  let clearDB = true;
  for (const e of target.values()) {
    if (e.isStorage || e.isGfarm) {
      clearDB = false;
      endRunKey(projectRootDir, e.ssh); //the connection is kept for the remote file browser, a key of the run is not
      continue;
    }
    //disconnect() returns a Promise which is rejected if the master connection can not be closed
    Promise.resolve(e.ssh.disconnect()).catch((err)=>{
      getLogger(projectRootDir).warn(`disconnect from ${e.hostinfo?.host} failed`, err);
    });
  }
  if (clearDB) {
    _internal.db.get(projectRootDir).clear();
  }
}

/**
 * ask the passphrase of the JWT server (Gfarm) to client. SSH never asks for one
 * @param {string} clientID - socket's ID
 * @param {string} hostname - hostname which request password
 * @param {string} mode - password or passphrase
 * @param {string | null} JWTServerURL - URL of JWT server if requesting JWT-server passphrase this arg must be specified
 * @returns {Promise} - resolve when get password from browser, rejected if user cancel password input
 */
function askPassword(clientID, hostname, mode, JWTServerURL = null) {
  if (typeof JWTServerURL !== "string" || JWTServerURL === "") {
    return Promise.reject(new Error("WHEEL does not ask for an SSH password or passphrase"));
  }
  return new Promise((resolve, reject)=>{
    _internal.emitAll(clientID, "askPassword", hostname, mode, JWTServerURL, (data)=>{
      if (data === null) {
        const err = new Error("user canceled ssh password prompt");
        err.reason = "CANCELED";
        reject(err);
      }
      resolve(data);
    });
  });
}
_internal.askPassword = askPassword;

/**
 * create necessary ssh instance
 * @param {string} projectRootDir - project's root path
 * @param {string} remoteHostName - name property in hostInfo object
 * @param {object} hostinfo - one of the ssh connection setting in remotehost json
 * @param {string} clientID - socket's ID
 * @param {boolean} isStorage - whether this host is used for remote storage component or not
 * @returns {object} - ssh instance
 */
async function createSsh(projectRootDir, remoteHostName, hostinfo, clientID, isStorage) {
  await agentRelayForgetOther(_internal.db.get(projectRootDir), hostinfo.id, clientID);
  return checkedConnection(hostinfo,
    ()=>{ return _internal.db.get(projectRootDir)?.get(hostinfo.id)?.ssh; },
    ()=>{ return _internal.db.get(projectRootDir)?.delete(hostinfo.id); },
    (settings)=>{ return openSsh(projectRootDir, remoteHostName, settings, clientID, isStorage); });
}

async function openSsh(projectRootDir, remoteHostName, hostinfo, clientID, isStorage) {
  if (hostinfo.renewInterval) {
    hostinfo.ControlPersist = hostinfo.renewInterval * 60;
  }
  if (hostinfo.readyTimeout) {
    hostinfo.ConnectTimeout = Math.floor(hostinfo.readyTimeout / 1000);
  }
  if (!accessChecksEnabled() && _internal.verboseSsh) {
    hostinfo.sshOpt = ["-vvv"];
  }
  if (hostinfo.username) {
    if (!hostinfo.user) {
      hostinfo.user = hostinfo.username;
    }
    delete hostinfo.username;
  }
  if (!hostinfo.rcfile) {
    hostinfo.rcfile = "/etc/profile";
  }

  hostinfo = agentRelayRoute(hostinfo, clientID);
  if (!accessChecksEnabled()) hostinfo = await keyOnly(hostinfo);
  const ssh = new _internal.SshClientWrapper(hostinfo);
  const login = watchLogin(ssh);
  const timeout = hostinfo.ConnectTimeout > 120 ? hostinfo.ConnectTimeout : 120;
  try {
    const success = await ssh.canConnect(accessChecksEnabled() ? sshTimeout(hostinfo) : timeout);
    if (!success) throw new Error("SSH authentication failed");
    _internal.addSsh(projectRootDir, hostinfo, ssh, isStorage);
  } catch (e) {
    closeLogin(ssh);
    const refused = loginRefused(e, hostinfo);
    if (refused) throw refused;
    if (e.reason === "CANCELED") {
      throw e;
    }
    if (e.code === "CONTROL_SOCKET_FAILED" || e.message === "Control socket creation failed") {
      e.message += "you can avoid this error by using SSH_CONTROL_PERSIST_DIR environment variable\n";
      e.message += "please refer to https://riken-rccs.github.io/OPEN-WHEEL/attention";

      throw e;
    }
    const hint = agentRelayHint(hostinfo);
    const known = login.failure(e, hint);
    if (known.code && accessChecksEnabled()) { //an AI agent gets our own text, not the answer of the remote host
      known.cause = e;
      throw known;
    }
    const advice = known.code ? ` (${known.message.replace(/^ssh connection failed: /, "")})` : hint;
    //keep the cause (e.g. "Connection refused") so that the user can see why the connection failed
    //e.code, e.output (the tail of the output of ssh) are set by ssh-client-wrapper
    const err = new Error(`ssh connection failed (${remoteHostName}): ${e.message}${advice}`, { cause: e });
    err.code = e.code ?? known.code;
    throw err;
  }
  return ssh;
}

export {
  addSsh,
  getSsh,
  getSshHostinfo,
  removeSsh,
  askPassword,
  createSsh,
  hasEntry,
  _internal
};
