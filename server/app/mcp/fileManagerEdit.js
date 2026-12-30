/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { projectJsonFilename } from "../db/db.js";
import { onCommitFiles } from "../handlers/fileManager.js";
import { enqueueProjectOperation } from "../handlers/workflowEditor.js";
import { assertEditable } from "./editable.js";
import { bumpRevision, guardQueuedEdit } from "./revision.js";

//The local file browser expects an object or null for creation, booleans
//for rename and removal. Keep its acknowledgement until the edit is recorded.
export function fileManagerEdit(event, handler, failure) {
  return async (root, ...args)=>{
    const ack = args.pop();
    if (typeof ack !== "function")
      return;
    if (args.length + 2 !== handler.length)
      return ack(failure);
    //the same handlers serve directories outside projects, such as the home directory: no edit to protect
    if (typeof root === "string" && !existsSync(path.join(root, projectJsonFilename)))
      return handler(root, ...args, ack);
    if (event === "commitFiles") {
      const files = args[0];
      if (!Array.isArray(files) || !files.length
        || files.some((file)=>{ return typeof file?.name !== "string" || !file.name; }))
        return ack(false);
    }
    let result = failure;
    try {
      const guard = guardQueuedEdit(root);
      await enqueueProjectOperation(root, async ()=>{
        guard();
        await assertEditable(root);
        await handler(root, ...args, (value)=>{
          result = value;
        });
        if (result)
          bumpRevision(root, event, {});
      });
    } catch {
      result = failure;
    }
    ack(result);
  };
}

//The project operation waits for the dialog outside the edit queue.
export async function commitSelection(root, files) {
  let saved = false;
  await fileManagerEdit("commitFiles", onCommitFiles, false)(root, files, (ok)=>{
    saved = ok;
  });
  return saved;
}

export async function waitForFileEdits(root) {
  const guard = guardQueuedEdit(root);
  await enqueueProjectOperation(root, async ()=>{
    guard();
    await assertEditable(root);
  });
}
