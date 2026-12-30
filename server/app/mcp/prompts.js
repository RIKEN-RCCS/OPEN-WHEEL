/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * WHEEL emits interactive questions to the requesting client's room.
 * MCP sessions use rooms named "mcp:<room>" that no browser joins, so emitAll()
 * (server/app/handlers/commUtils.js) hands such requests to declineHeadlessPrompt().
 * No Socket.IO id (base64url) or project room (an absolute path) starts with "mcp:".
 */
import { createPromptDecliner } from "./collab_core/headlessPrompts.js";

export const MCP_ROOM_PREFIX = "mcp:";

const decliner = createPromptDecliner({
  isHeadless: (room)=>{ return typeof room === "string" && room.startsWith(MCP_ROOM_PREFIX); }
});

export const declineHeadlessPrompt = decliner.decline;
export const takeDeclinedPrompts = decliner.take;
