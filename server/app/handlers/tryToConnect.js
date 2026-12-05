/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
"use strict";
//ssh-client-wrapper 3.x is an ES module, require() returns its namespace object
const SshClientWrapper = require("ssh-client-wrapper").default;
const { getLogger } = require("../logSettings");
const logger = getLogger();
const { remoteHost } = require("../db/db");
const { askPassword } = require("../core/sshManager.js");

/**
 * try to connect remote host via ssh
 * @param {string} clientID - socketIO client's ID string
 * @param {object} hostInfo - target host's information
 * @param {Function} cb - call back function called with string "success" or "error"
 */
async function onTryToConnect(clientID, hostInfo, cb) {
  hostInfo.password = askPassword.bind(null, clientID, hostInfo.name, "password", null);
  hostInfo.passphrase = askPassword.bind(null, clientID, hostInfo.name, "passphrase", null);
  if (process.env.WHEEL_VERBOSE_SSH) {
    hostInfo.sshOpt = ["-vvv"];
  }
  const ssh = new SshClientWrapper(hostInfo);
  logger.debug(`try to connect ${hostInfo.user}@${hostInfo.host}:${hostInfo.port}`);

  try {
    await ssh.canConnect(120);
  } catch (err) {
    if (err.reason === "CANCELED") {
      logger.info("tryToConnect canceled by user");
      return cb("canceled");
    }
    logger.error("tryToConnect failed with", err);
    //Error's message is not an enumerable property, so it is lost when the error is sent to the browser
    return cb({ ...err, message: err.message });
  }
  try {
    await ssh.disconnect();
  } catch (err) {
    logger.warn(`disconnect from ${hostInfo.host} after the connection check failed`, err);
  }
  return cb("success");
}
async function onTryToConnectById(clientID, id, cb) {
  const hostInfo = remoteHost.get(id);
  await onTryToConnect(clientID, hostInfo, cb);
}

module.exports = {
  onTryToConnectById,
  onTryToConnect
};
