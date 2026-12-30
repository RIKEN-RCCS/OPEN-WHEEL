/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//A server that died in the middle of an agent's batch leaves it half done. Tell the person who opens
//the project. An agent sees the same in project_status.
import { unfinishedBatches } from "./collab_core/fileUndo.js";

export function registerUnfinishedBatch(socket) {
  const root = socket.handshake.auth.projectRootDir;
  if (typeof root !== "string")
    return;

  //the screen listens to messages by the time it asks for this
  socket.once("getProjectJson", async ()=>{
    const folders = await unfinishedBatches(root).catch(()=>{
      return [];
    });
    if (folders.length > 0)
      socket.emit("showMessage", { message: `AI による変更が途中で止まり、元に戻っていません。変更前のファイルは、プロジェクトの ${folders.join("、")} にあります。ワークフローを確認し、不要になったらこのフォルダを削除してください。`, timeout: -1 });
  });
}
