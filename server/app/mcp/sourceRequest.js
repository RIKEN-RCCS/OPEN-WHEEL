/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//A Source component with "upload on demand" asks one screen for its file while the project is starting,
//when no other upload is accepted. The file takes its place once it has arrived and the person has
//confirmed it. A cancelled, late or foreign upload changes nothing.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const name = "UPLOAD_ONDEMAND";
const cancelled = ()=>{
  return new Error("Source upload cancelled");
};

export async function askCompatible(requests, socket, root, component, probeMs = 1500) {
  let ready = false;
  try {
    ready = await socket.timeout(probeMs).emitWithAck("probeSourceInputV1");
  } catch {
    throw Error("Source upload protocol unavailable");
  }
  if (ready !== true || !socket.connected)
    throw Error("Source upload protocol unavailable");
  return requests.ask(socket, root, component);
}

export function sourceRequests({ inspect, timeout = 60000, rename = fs.rename }) {
  const pending = new Map();
  const targets = new Set();
  async function ask(socket, root, component) {
    const request = randomUUID();
    const snapshot = await inspect(root, component.ID);
    if (!socket.connected || pending.has(socket) || targets.has(snapshot.dir))
      throw cancelled();
    const done = Promise.withResolvers();
    const entry = { request, root, snapshot };
    let closed = false;
    function finish(error) {
      if (closed)
        return;
      closed = true;
      //eslint-disable-next-line no-use-before-define -- runs only after it is defined
      clearTimeout(timer);
      pending.delete(socket);
      targets.delete(snapshot.dir);
      socket.off("disconnect", cancel);
      if (entry.file)
        fs.unlink(entry.file).catch(()=>{});
      if (error)
        done.reject(error);
      else done.resolve(name);
    }
    function cancel() {
      finish(cancelled());
    }
    async function commit() {
      if (!entry.confirmed || !entry.file || entry.busy || closed)
        return;
      entry.busy = true;

      try {
        const current = await inspect(root, component.ID);
        if (closed)
          return;
        if (!socket.connected || current.id !== snapshot.id || current.dir !== snapshot.dir)
          return cancel();
        //Use the server's component directory. Never accept a client-supplied destination.
        //Once dispatched, rename cannot be cancelled. Hold the target until it settles.
        //eslint-disable-next-line no-use-before-define -- runs only after it is defined
        clearTimeout(timer);
        socket.off("disconnect", cancel);
        await rename(entry.file, path.join(current.dir, name));
        finish();
      } catch { cancel(); }
    }
    const timer = setTimeout(cancel, timeout);
    entry.commit = commit;
    pending.set(socket, entry);
    targets.add(snapshot.dir);
    socket.once("disconnect", cancel);

    try {
      socket.emit("askUploadSourceFile", component.ID, component.name, component.description, request, (answer)=>{
        if (closed || entry.confirmed)
          return;
        if (answer !== name)
          return cancel();
        entry.confirmed = true;
        void commit();
      });
    } catch { cancel(); }
    return done.promise;
  }

  async function receive(socket, file) {
    const entry = pending.get(socket);
    const m = file.meta;
    if (!entry || !file.success || !file.pathName || entry.file || !socket.connected
      || m.sourceRequest !== entry.request || m.clientID !== socket.id || m.projectRootDir !== entry.root
      || m.orgName !== name || m.remotehost || m.remoteUploadPath || m.isComponentImport
      || typeof m.currentDir !== "string" || m.componentDir !== m.currentDir
      || path.resolve(entry.root, m.currentDir) !== entry.snapshot.dir) {
      if (file.pathName)
        await fs.unlink(file.pathName).catch(()=>{});
      socket.emit("uploadRejected", { id: file.id, code: "UPLOAD_FAILED" });
      return false;
    }
    entry.file = file.pathName;
    await entry.commit();
    return true;
  }
  return { ask, receive };
}
