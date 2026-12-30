/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Every tool answer about a project also says what a person changed on the WHEEL screen since
 * this agent's last call, and what the person wrote to the agent, so that both can edit together in real time.
 */
import { PersonChanges } from "./collab_core/personChanges.js";
import { changesSince } from "./revision.js";
import { projectID, resolveProject } from "./tools/common.js";
import { personMessages } from "./personMessage.js";

/**One more entry in a tool's answer, for clients that read the text and for those that read the data. */
function withNews(answer, name, news) {
  if (!news)
    return answer;
  const entry = { [name]: news };
  return { ...answer, content: [...answer.content, { type: "text", text: JSON.stringify(entry, null, 2) }], ...answer.structuredContent && { structuredContent: { ...answer.structuredContent, ...entry } } };
}

/**
 * wrap registerTool of one MCP session's server; call before the tools are registered
 * @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server - MCP server
 * @returns {Function} (projectRootDir) => revision up to which this agent has been told, if any
 */
export function tellAgentOfPersonChanges(server) {
  const told = new PersonChanges();
  const register = server.registerTool.bind(server);
  server.registerTool = (name, definition, handler)=>{
    return register(name, definition, async (args, extra)=>{
      const answer = await handler(args, extra);
      if (typeof args?.project !== "string")
        return answer;
      let news;
      let written;
      try {
        const root = resolveProject(args.project);
        news = told.news(projectID(root), (base)=>{
          return changesSince(root, base);
        });
        if (!extra?.signal?.aborted)
          written = personMessages.news(projectID(root));
      } catch {
        return answer; //deleted or renamed by this call: nothing to compare with
      }
      //workflow_changes_since has just listed them.
      const listed = name === "workflow_changes_since" && !answer.isError;
      return withNews(withNews(answer, "person_changes", listed ? null : news), "person_messages", written);
    });
  };
  return (root)=>{
    return told.lastTold(projectID(root));
  };
}
