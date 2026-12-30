/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Changes to a project's files that WHEEL makes outside of the project's edit queue. In the queue
 * they cannot fall into the middle of an agent's batch, which would take them back when it fails.
 */
import fs from "node:fs";
import path from "node:path";
import { enqueueProjectOperation, startProjectEdits, stopProjectEdits } from "../handlers/workflowEditor.js";
import { projectList } from "../db/db.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { finishUndo } from "./collab_core/fileUndo.js";
import { assertEditable, isStarting } from "./editable.js";
import { flushEditorSaves, keepsWaitingEdits } from "./personWork.js";
import { guardQueuedEdit } from "./revision.js";

/**For what belongs to no state of the project, e.g. save and revert, which have their own rules. */
export function inTurn(root, change) {
  //an agent's reset holds the queue already
  return keepsWaitingEdits(root) ? change() : enqueueProjectOperation(root, change);
}

/**A project can be open without being in the list. One that is in it must not be moved meanwhile. */
function stillHere(root) {
  const listed = projectList.getAll().some((row)=>{
    return row.path === root;
  });
  return listed ? guardQueuedEdit(root) : ()=>{};
}

/**For an edit: only while the project can be edited, and with the text that the editor still holds. */
export function editInTurn(root, change) {
  const guard = stillHere(root);
  return enqueueProjectOperation(root, async ()=>{
    guard();
    await assertEditable(root);
    await flushEditorSaves(root);
    return change();
  });
}

/**
 * For putting one component back to its saved state. The screen offers that in a project that is
 * locked after a failed or stopped run as well, so only a run is in the way.
 */
export function resetInTurn(root, change) {
  const guard = stillHere(root);
  return enqueueProjectOperation(root, async ()=>{
    guard();
    const { state } = await getProjectJson(root);
    if (isStarting(root) || ["preparing", "running", "holding"].includes(state))
      throw Object.assign(new Error(`the project is running (state=${state})`), { code: "NOT_EDITABLE" });
    await finishUndo(root);
    return change();
  });
}

/**Reading needs no turn. Only a file that is not there is created, which is a change. */
export function openInTurn(root, filename, open) {
  if (fs.existsSync(path.resolve(filename)))
    return open();
  return enqueueProjectOperation(root, open).catch((err)=>{
    if (err.code !== "EDIT_DROPPED")
      throw err;
    return openInTurn(root, filename, open);
  });
}

/**Finish the running edit of each project, then keep further ones waiting until remove() has ended. */
export async function withoutEdits(roots, remove) {
  try {
    await Promise.all(roots.map((root)=>{
      return stopProjectEdits(root).catch(()=>{});
    }));
    return await remove();
  } finally {
    roots.forEach(startProjectEdits);
  }
}
