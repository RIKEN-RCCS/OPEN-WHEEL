/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//A connected browser keeps WHEEL's existing one-minute "keep both" default.
//Once disconnected, the owner can no longer answer this upload's question.
export function askLocalUploadConflict(socket, file) {
  if (!socket.connected)
    return Promise.resolve(null);
  return new Promise((resolve)=>{
    const uploadId = file.id;
    function finish(choice) {
      //eslint-disable-next-line no-use-before-define -- runs only after it is defined
      clearTimeout(timer);
      socket.off("disconnect", cancel);
      socket.off("resolveUploadConflict", answer);
      resolve(choice);
    }
    function cancel() {
      finish(null);
    }
    function answer(response) {
      if (response?.uploadId !== uploadId)
        return;
      finish(["skip", "rename", "overwrite"].includes(response.choice) ? response.choice : null);
    }
    const timer = setTimeout(()=>{
      if (!socket.connected)
        return cancel();
      finish("rename");
      socket.emit("uploadConflictExpired", { uploadId });
    }, 60000);
    socket.once("disconnect", cancel);
    socket.on("resolveUploadConflict", answer);

    try {
      socket.emit("uploadConflict", { filename: file.meta.orgName, uploadId });
    } catch {
      cancel();
    }
  });
}
