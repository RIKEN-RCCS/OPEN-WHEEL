/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
"use strict";
import { getSio } from "../core/global.js";
import { declineHeadlessPrompt } from "../mcp/prompts.js";
import { askUnsavedOnSocket } from "../mcp/unsavedPrompt.js";

/**
 * promised version of socketIO.emit()
 * @param {Function} emit - socketIO's emit()
 * this function is resolved when ack is called on opposite side
 */
async function emitWithPromise(emit, ...args) {
  return new Promise((resolve)=>{
    emit(...args, resolve);
  });
}

/**
 * emit something to all client in the room
 * @param {string} room - room ID
 *
 * memo room should be projectRootDir or individual client ID
 */
async function emitAll(room, eventName, ...args) {
  if (declineHeadlessPrompt(room, eventName, args)) return;
  if (eventName === "unsavedFiles") return askUnsavedOnSocket(getSio()?.sockets.sockets.get(room), ...args);
  const sio = getSio();
  if (!sio) {
    return false;
  }
  const sockets = await sio.in(room).fetchSockets();
  for (const socket of sockets) {
    socket.emit(eventName, ...args);
  }
}

export {
  emitWithPromise,
  emitAll
};
