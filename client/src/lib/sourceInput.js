/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Screen side of server/app/mcp/sourceRequest.js, used by uploadSourceFileDialog.vue.
export function probeSourceInput(reply) {
  reply(true);
}

export function handleSourceInput(id, name, description, request, reply) {
  //The original server sends its acknowledgement as the fourth argument.
  if (typeof request === "function")
    return request(null);
  if (typeof reply !== "function")
    return;
  if (typeof request !== "string" || !request)
    return reply(null);
  this.sourceRequest = request;
  this.openSourceDialog(id, name, description, reply);
}
