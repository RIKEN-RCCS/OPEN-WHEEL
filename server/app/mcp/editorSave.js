/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import path from "node:path";
import { AsyncResource } from "node:async_hooks";
import { onSaveFile } from "../handlers/rapid.js";
import { enqueueProjectOperation } from "../handlers/workflowEditor.js";
import { assertEditable } from "./editable.js";
import { bumpRevision, guardQueuedEdit } from "./revision.js";

//WHEEL answers every waiting save of a file when it writes the last one: record one change
const latest = new Map();

//Queue admission only. WHEEL still coalesces saves and flushes pending writes
//before validation. Waiting for the delayed callback here would stall startup.
export async function saveEditorFile(root, filename, dirname, content, ack) {
  if (typeof ack !== "function")
    return;

  try {
    const guard = guardQueuedEdit(root);
    await enqueueProjectOperation(root, async ()=>{
      guard();
      await assertEditable(root);
      const target = path.resolve(dirname, filename);
      const save = Symbol();
      latest.set(target, save);
      //an agent's request may cause the write: it stays this person's change
      await onSaveFile(root, filename, dirname, content, AsyncResource.bind((result)=>{
        if (latest.get(target) === save) {
          latest.delete(target);
          if (result === true)
            bumpRevision(root, "saveFile", { name: path.relative(root, target) });
        }
        return ack(result === true);
      }));
    });
  } catch {
    ack(false);
  }
}
