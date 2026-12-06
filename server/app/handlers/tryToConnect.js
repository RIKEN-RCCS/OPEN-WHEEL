/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
"use strict";
import SshClientWrapper from "ssh-client-wrapper";
import { getLogger, notifyUser } from "../logSettings.js";
const logger = getLogger();
import { remoteHost, verboseSsh } from "../db/db.js";
import { askPassword } from "../core/sshManager.js";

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
  hostInfo.password = askPassword.bind(null, clientID, hostInfo.name, "password", null);
  hostInfo.passphrase = askPassword.bind(null, clientID, hostInfo.name, "passphrase", null);
  if (verboseSsh) {
    hostInfo.sshOpt = ["-vvv"];
  }
  const ssh = new _internal.SshClientWrapper(hostInfo);
  logger.debug(`try to connect ${hostInfo.user}@${hostInfo.host}:${hostInfo.port}`);

  try {
    await ssh.canConnect(120);
  } catch (err) {
    if (err.reason === "CANCELED") {
      logger.info("tryToConnect canceled by user");
      return cb("canceled");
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
  const hostInfo = remoteHost.get(id);
  await onTryToConnect(clientID, hostInfo, cb);
}

export {
  onTryToConnectById,
  onTryToConnect,
  _internal
};
