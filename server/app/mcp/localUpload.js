/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import fs from "node:fs/promises";
import { enqueueProjectOperation } from "../handlers/workflowEditor.js";
import { notifyUser } from "../logSettings.js";
import { assertEditable } from "./editable.js";
import { bumpRevision, guardQueuedEdit } from "./revision.js";

//Capture the project before the conflict prompt. Only the final local move
//and staging run in the edit queue, never the wait for a browser response.
export async function prepareLocalUpload(root, file, socket) {
  const guard = guardQueuedEdit(root);
  let placed = false;
  async function reject(err) {
    //pathName is the uploader's temporary file, never the destination.
    try {
      if (!placed)
        await fs.unlink(file.pathName);
    } catch (cleanup) {
      if (cleanup.code !== "ENOENT")
        notifyUser(root, "Could not remove temporary upload");
    }
    const code = err.code === "NOT_EDITABLE" ? err.code : "UPLOAD_FAILED";
    socket.emit("uploadRejected", { id: file.id, code });
    if (placed)
      notifyUser(root, "File placed but upload processing failed. Check the project before retrying.");
    else notifyUser(root, code === "NOT_EDITABLE" ? "Upload rejected while project is read-only" : "Upload failed");
    return null;
  }

  try {
    guard();
    await assertEditable(root);
  } catch (err) {
    return reject(err);
  }
  return async (install)=>{
    let filename;
    try {
      await enqueueProjectOperation(root, async ()=>{
        guard();
        await assertEditable(root);
        filename = await install(()=>{
          placed = true;
          bumpRevision(root, "uploadFile", {});
        });
      });
      return filename;
    } catch (err) {
      return reject(err);
    }
  };
}
