/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Which runs have been stopped, and what may still be written for them.
 *
 * WHEEL resets a stopped task to "not-started" in memory only (core/taskUtil.js), while handlers
 * that were in the middle of a step can still write "running" to the component file. The writers
 * ask this module, so that nothing written after a stop says that the component is active.
 * No WHEEL imports: core/componentJsonIO.js loads this file while WHEEL is still starting.
 */
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const ACTIVE = ["running", "waiting", "queued", "stage-in"];
const ENDED = ["finished", "failed", "unknown", "stage-out"];
export const isActive = (state)=>{
  return ACTIVE.includes(state);
};

const stopped = new Set(); //projects whose last run was stopped
const stopping = new Map(); //projects being stopped now -> number of requests
const tasks = new WeakSet(); //task objects of stopped runs. A rerun reads new objects from disk.
const writes = new Map(); //project -> component writes in progress

export const isStopping = (root)=>{
  return stopping.has(root);
};

/**WHEEL resets the state when it cancels a task. Until then the outcome still counts. */
export const isStoppedTask = (task)=>{
  return tasks.has(task) && task.state === "not-started";
};

export function beginRun(root) {
  stopped.delete(root);
}

/**
 * Mark the run as stopped from this moment, in every nested dispatcher.
 * @returns {Function} undo, for a stop that failed (e.g. the scheduler refused to cancel)
 */
export function markStopped(root, dispatcher) {
  const undo = [()=>{
    return stopped.delete(root);
  }];
  stopped.add(root);
  stopping.set(root, (stopping.get(root) ?? 0) + 1);
  const mark = (d)=>{
    const previous = d.stoppedExternally;
    d.stoppedExternally = true;
    undo.push(()=>{
      d.stoppedExternally = previous;
    });

    for (const task of d.runningTasks ?? []) {
      //the task whose failure caused the stop: its event may arrive after the dispatcher has ended
      if (["failed", "unknown"].includes(task.state))
        d.setStateFlag(task.state);
      if (ENDED.includes(task.state))
        continue;
      tasks.add(task);
      undo.push(()=>{
        return tasks.delete(task);
      });
    }
    for (const child of d.children ?? []) {
      mark(child);
      if (child.hasFailedComponent)
        d.setStateFlag("failed");
      if (child.hasUnknownComponent)
        d.setStateFlag("unknown");
    }
  };
  mark(dispatcher);
  return ()=>{
    return undo.forEach((step)=>{
      return step();
    });
  };
}

export function endStopping(root) {
  const count = stopping.get(root) - 1;
  if (count > 0)
    stopping.set(root, count);
  else stopping.delete(root);
}

/**Call before a component file is written. "stopped" is a state of projects, not of components. */
export function settleState(root, dir, component) {
  if (!stopped.has(root) || path.resolve(dir) === path.resolve(root))
    return;
  if (isActive(component.state) || component.state === "stopped")
    component.state = "not-started";
}

/**Remember a write until it has ended, so that the last check after a stop sees its result. */
export function trackWrite(root, write) {
  const promise = Promise.resolve(write);
  if (!writes.has(root))
    writes.set(root, new Set());
  const pending = writes.get(root);
  pending.add(promise);
  const done = ()=>{
    pending.delete(promise);
    if (pending.size === 0 && writes.get(root) === pending)
      writes.delete(root);
  };
  promise.then(done, done);
  return promise;
}

export async function writesEnded(root) {
  await Promise.allSettled([...writes.get(root) ?? []]);
}

/**
 * After a failed operation: some functions of WHEEL start a write, fail at the next step and leave the
 * write (and the git add after it) running. Wait until there is none left, so that none comes after an undo.
 */
export async function writesSettled(root) {
  do {
    await writesEnded(root);
    await delay(20);
  } while (writes.has(root));
}
