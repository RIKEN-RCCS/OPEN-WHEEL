/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Tell open WHEEL GUIs who changed the workflow.
 *
 * Every revision bump and every refused agent edit is sent to the project's
 * room as the Socket.IO event "wheelChangeNotice" with a plain-Japanese text
 * built by collab_core/changeNotice.js. The socket that made a GUI edit does
 * not receive its own notice. Product behaviour is otherwise unchanged.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { runPacket } from "../agent_relay/ownConnection.js";
import { getSio } from "../core/global.js";
import { cleanName, describeChange, describeRejection } from "./collab_core/changeNotice.js";

const origin = new AsyncLocalStorage();
const agentNames = new Map();
const people = new WeakMap(); //entry of the change log -> login user

/**Remember how to look up the MCP client name (sent in initialize) for an actor. */
export function nameAgent(actor, lookup) {
  agentNames.set(actor, lookup);
}

export function forgetAgent(actor) {
  agentNames.delete(actor);
}

function agentName(actor) {
  try {
    return agentNames.get(actor)?.();
  } catch {
    return undefined;
  }
}

/**Record which browser socket (and login user, if any) sent each GUI event. */
export function registerChangeOrigin(socket) {
  socket.use((packet, next)=>{
    origin.run({ socketID: socket.id, user: socket.request?.user?.username }, ()=>{
      return runPacket(socket, packet, next);
    });
  });
}

/**Socket ID of the browser whose event is being handled, if any. */
export function currentSocket() {
  return origin.getStore()?.socketID;
}

function emitNotice(room, notice, except) {
  const sio = getSio();
  if (!sio || typeof room !== "string")
    return;
  const target = except ? sio.to(room).except(except) : sio.to(room);
  target.emit("wheelChangeNotice", notice);
}

/**One successful edit. Called from the RevisionLog change hook. */
export function publishChange(room, entry) {
  try {
    const agent = entry.actor?.startsWith("mcp:");
    const from = agent ? undefined : origin.getStore();
    if (from?.user)
      people.set(entry, from.user);
    const notice = describeChange(entry, { agentName: agentName(entry.actor), user: from?.user });
    emitNotice(room, notice, from?.socketID);
  } catch {
    /*a notice must never break an edit */
  }
}

/**Who made a change, for the project's own history. An AI agent is not told the names of people. */
export function changeAuthor(entry) {
  if (entry.actor?.startsWith("mcp:"))
    return `AI agent ${cleanName(agentName(entry.actor)) || entry.actor.slice(4)}`;
  return people.get(entry) ?? "WHEEL screen";
}

/**An agent edit that was refused or rolled back: nothing changed, say why. */
export function publishRejection(room, error, { actor, operations, revision }) {
  if (!actor?.startsWith("mcp:"))
    return;

  try {
    emitNotice(room, describeRejection(error, { actor, agentName: agentName(actor), operations, revision }));
  } catch {
    /*a notice must never hide the original error */
  }
}
