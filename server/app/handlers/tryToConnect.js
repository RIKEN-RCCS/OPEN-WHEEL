/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { agentRelayClient, agentRelayTestRefused } from "../agent_relay/mount.js";
import { accessChecksEnabled, testRegisteredHost } from "../mcp/connectionAccess.js";
"use strict";
import SshClientWrapper from "ssh-client-wrapper";
import { getLogger, notifyUser } from "../logSettings.js";
const logger = getLogger();
import { remoteHost, verboseSsh } from "../db/db.js";
import { closeLogin, keyOnly, loginRefused, reportRefusedTest } from "../mcp/keyLogin.js";

const _internal = {
  SshClientWrapper
};

/**
 * try to connect remote host via ssh
 * @param {string} clientID - socketIO client's ID string
 * @param {object} hostInfo - target host's information
 * @param {Function} cb - call back function called with string "success" or "error"
 */
async function onTryToConnect(clientID, hostInfo, cb) {
  if (agentRelayTestRefused(hostInfo, clientID, cb)) return;
  if (accessChecksEnabled()) {
    const result = await testRegisteredHost(hostInfo, agentRelayClient(SshClientWrapper, clientID));
    return cb(result instanceof Error ? reportRefusedTest(clientID, result) : result);
  }
  let ssh;
  try {
    logger.debug(`try to connect ${hostInfo.user}@${hostInfo.host}:${hostInfo.port}`);
    ssh = new (agentRelayClient(_internal.SshClientWrapper, clientID))(await keyOnly(hostInfo, verboseSsh));
    if (!await ssh.canConnect(120)) throw new Error("SSH test failed");
  } catch (err) {
    closeLogin(ssh);
    const refused = loginRefused(err, hostInfo);
    if (refused) {
      return cb(reportRefusedTest(clientID, refused));
    }
    notifyUser("default", "connection test failed:", err);
    //the message of an Error is not sent through Socket.IO, so send a plain object
    //(code, host, output, lineNumber of HostKeyError etc. are kept)
    return cb({ ...err, message: err.message });
  }
  try {
    await ssh.disconnect();
  } catch (err) {
    //the connection check itself has succeeded
    logger.warn(`disconnect from ${hostInfo.host} after the connection check failed`, err);
  }
  return cb("success");
}
async function onTryToConnectById(clientID, id, cb) {
  const hostInfo = remoteHost.get(id) ?? (accessChecksEnabled() ? { id } : undefined);
  await onTryToConnect(clientID, hostInfo, cb);
}

export {
  onTryToConnectById,
  onTryToConnect,
  _internal
};
