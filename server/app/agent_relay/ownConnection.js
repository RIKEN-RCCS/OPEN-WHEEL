/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Per-user signer: a request for remote files that a person sends from the WHEEL screen may use only
 * the ssh connection that this person opened. WHEEL keeps one connection per project and host, and
 * its own code for runs may use it for anybody, e.g. when another user stops the run.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const EVENTS = new Set(["requestRemoteConnection", "createNewRemoteFile", "createNewRemoteDir", "createGfarmDir",
  "getRemoteGfarmFileList", "getRemoteFileList", "downloadRemote", "getRemoteGfarmTarFileList", "getGfarmXattr",
  "renameRemoteFile", "renameGfarmFile", "removeRemoteFile", "removeGfarmFile"]);
const request = new AsyncLocalStorage();

/**Run fn as a request for remote files of the user logged in on this socket. */
export function asFileRequest(socket, projectRootDir, fn) {
  return request.run({ user: socket.request?.user?.username, projectRootDir }, fn);
}

/**The same for a Socket.IO packet, if its event is such a request. */
export function runPacket(socket, [event, projectRootDir], next) {
  return EVENTS.has(event) ? asFileRequest(socket, projectRootDir, next) : next();
}

/**@returns {{user: string|undefined, projectRootDir: string}|undefined} - the request being handled */
export function currentFileRequest() {
  return request.getStore();
}
