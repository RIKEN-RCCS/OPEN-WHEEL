/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Only the browser which requested the operation may answer this question.
//A lost connection must release the project operation without discarding files.
export function askUnsavedOnSocket(socket, files, reply) {
  if (!socket?.connected)
    return reply(["cancel"]);
  let settled = false;
  function finish(answer) {
    if (settled)
      return;
    settled = true;
    socket.off("disconnect", cancel);
    reply(answer);
  }
  function cancel() {
    finish(["cancel"]);
  }
  socket.once("disconnect", cancel);

  try {
    socket.emit("unsavedFiles", files, finish);
  } catch {
    cancel();
  }
}
