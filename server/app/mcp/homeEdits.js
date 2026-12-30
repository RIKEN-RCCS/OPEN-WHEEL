/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { assertEditable } from "./editable.js";
import { flushEditorSaves } from "./personWork.js";
import { projectList } from "../db/db.js";
import { enqueueProjectOperation } from "../handlers/workflowEditor.js";
import { bumpRevision, getRevision, guardQueuedEdit, runAsActor } from "./revision.js";

/**Serialize Home metadata edits with agent updates. The client may still refer to an old path. */
export function editFromHome(root, expectedId, operation, edit, snapshot) {
  const guard = guardQueuedEdit(root, snapshot?.revision);
  return enqueueProjectOperation(root, async ()=>{
    const id = guard();
    if (snapshot !== undefined && (snapshot?.id !== id || !Number.isSafeInteger(snapshot?.revision))) {
      throw new Error("Invalid Home edit snapshot");
    }
    if (expectedId !== undefined && id !== expectedId)
      throw new Error("Project identity changed");
    await assertEditable(root);
    //after a rename the text editor's waiting save would go to the old folder
    await flushEditorSaves(root);
    return runAsActor("gui", async ()=>{
      await edit();
      bumpRevision(projectList.get(id).path, operation);
    });
  });
}

/**Capture before reading the description so a racing edit cannot certify an older value. */
export function descriptionVersion(root) {
  return { id: projectList.getAll().find((row)=>{
    return row.path === root;
  })?.id, revision: getRevision(root) };
}
