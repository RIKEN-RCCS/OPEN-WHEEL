/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { finishUndo } from "./collab_core/fileUndo.js";
import { markSaved } from "./revision.js";

//Validation restarts the edit queue before the dispatcher publishes "preparing".
//Cover that interval without writing a synthetic state to the project file.
const starting = new Set();
//from there to the very end of the run, or until its preparation has failed
const underWay = new Set();
export function isStarting(root) {
  return starting.has(root);
}
//Called right after the commit at the start of a run, while no edit can run.
export function markStarting(root) {
  markSaved(root);
  underWay.add(root);
  starting.add(root);
}

/**true for a run of this process. A state in the project file can be a leftover, e.g. after WHEEL was killed. */
export function isUnderWay(root) {
  return underWay.has(root);
}
export function endRun(root) {
  underWay.delete(root);
}
export async function publishPreparing(root, publish) {
  try {
    await publish();
  } finally {
    starting.delete(root);
  }
}

//Call inside the project queue, immediately before the edit or lease decision.
export async function assertEditable(projectRootDir) {
  const pj = await getProjectJson(projectRootDir);
  if (isStarting(projectRootDir) || pj.readOnly || !["not-started", "finished", "failed", "stopped", "unknown"].includes(pj.state)) {
    const err = new Error(`project is not editable now (state=${pj.state}, readOnly=${Boolean(pj.readOnly)})`);
    err.code = "NOT_EDITABLE";
    throw err;
  }
  await finishUndo(projectRootDir);
  return pj;
}
