/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * MCP tool registry for WHEEL.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { registerProjectTools } from "./tools/projectTools.js";
import { registerHostAndRunTools } from "./tools/hostAndRunTools.js";
import { registerMessageTools } from "./tools/messageTools.js";
import { MCP_ROOM_PREFIX } from "./prompts.js";
import { nameAgent } from "./changeNotice.js";
import { setRoomOwner } from "./userTokens.js";
import { tellAgentOfPersonChanges } from "./tellAgent.js";

/**
 * The MCP SDK drops arguments that a tool does not know, and the tool then answers as if all had been
 * done. With strict inputs the agent is told which argument is unknown.
 */
function refuseUnknownArguments(server) {
  return { registerTool: (name, config, callback)=>{
    return server.registerTool(name, { ...config, inputSchema: z.strictObject(config.inputSchema ?? {}) }, callback);
  } };
}

/**
 * register every tool on one MCP server instance (one per MCP session)
 * @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server - MCP server
 * @param {{user?: string, tokenId?: string}} [principal] - who opened the session (per-user token)
 * @returns {{editor: string, hasRun: Function}} - the session's editor id and whether a run that it started is still active
 */
export function registerTools(server, principal) {
  //Keep transport identifiers out of editor events and prompt routing.
  const editor = "mcp:agent-" + randomUUID().slice(0, 8);
  const room = MCP_ROOM_PREFIX + randomUUID();
  //runs started in this session reach createSsh with clientID = room: record whose it is
  setRoomOwner(room, principal);
  const actor = ()=>{
    return editor;
  };
  //GUI notices show the name the MCP client sent in initialize (clientInfo.name).
  nameAgent(editor, ()=>{
    return server.server.getClientVersion()?.name;
  });
  const clientID = ()=>{
    return room;
  };
  const lastTold = tellAgentOfPersonChanges(server);
  const tools = refuseUnknownArguments(server);
  registerProjectTools(tools, actor, lastTold);
  const { hasRun } = registerHostAndRunTools(tools, clientID, actor);
  registerMessageTools(tools, actor);
  return { editor, hasRun };
}
