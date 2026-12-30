/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Helpers shared by the MCP tool groups.
 */
import path from "node:path";
//The same zod copy as the MCP SDK: with another copy, clients see neither descriptions nor limits.
import { z } from "zod/v4";
import { projectList } from "../../db/db.js";
import { getProjectJson } from "../../core/projectJsonFileOperator.js";
import { getComponentDir } from "../../core/componentJsonIO.js";
import { sendWorkflow, sendProjectJson, sendComponentTree } from "../../handlers/senders.js";

export const ProjectRef = z.string().describe("project id, name, or root path (see project_list)");

export const ok = (obj)=>{
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj };
};

/**Messages of WHEEL, git and Node name files by their full path; an agent gets the path in the project. */
function withoutServerPaths(message) {
  let text = String(message);
  for (const { path: root } of projectList.getAll())
    text = text.replaceAll(root + path.sep, "").replaceAll(root, "the project folder");
  return text;
}

export const fail = (err)=>{
  const body = { error: withoutServerPaths(err.message), code: err.code || "ERROR" };
  if (err.code === "REVISION_CONFLICT") {
    body.currentRevision = err.currentRevision;
    body.changes = err.changes;
  }
  if (err.hold) {
    //EDIT_IN_PROGRESS: which component a person is editing, and when to try again
    Object.assign(body, err.hold);
  }
  if (err.lost) {
    //PERSON_CHANGES: what the refused operation would have discarded
    Object.assign(body, err.lost);
  }
  if (err.filesLeft?.length > 0) {
    //changed by somebody else during a batch that was rolled back
    body.files_left = err.filesLeft;
  }
  if (err.errors) {
    body.details = err.errors;
  }
  return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }], isError: true };
};

/**
 * wrap a tool body so that exceptions become MCP tool errors (isError) instead of protocol errors
 * @param {Function} fn - async (args, extra) => object
 * @returns {Function} MCP tool callback
 */
export const wrap = (fn)=>{
  return async (args, extra)=>{
    try {
      return ok(await fn(args, extra));
    } catch (e) {
      return fail(e);
    }
  };
};

/**
 * resolve a project given its id, name or root path
 * @param {string} ref - project id | name | path
 * @returns {string} projectRootDir
 */
export function resolveProject(ref) {
  const hit = projectList.getAll().find((e)=>{
    return e.id === ref || e.path === ref || path.basename(e.path, ".wheel") === ref;
  });
  if (!hit) {
    const err = new Error(`project not found: ${ref}`);
    err.code = "NOT_FOUND";
    throw err;
  }
  return hit.path;
}

export function projectID(projectRootDir) {
  return projectList.getAll().find((e)=>{
    return e.path === projectRootDir;
  }).id;
}

export async function rootComponentID(projectRootDir) {
  const pj = await getProjectJson(projectRootDir);
  return Object.keys(pj.componentPath).find((id)=>{
    return pj.componentPath[id] === "./";
  });
}

/**
 * push the new state to every GUI that has this project open (existing Socket.IO events)
 * @param {string} projectRootDir - project root
 * @param {string|null} parentID - workflow level that changed
 */
export async function notifyGui(projectRootDir, parentID) {
  const parentDir = parentID ? await getComponentDir(projectRootDir, parentID, true) : projectRootDir;
  await sendWorkflow(null, projectRootDir, parentDir).catch(()=>{});
  await sendProjectJson(projectRootDir).catch(()=>{});
  await sendComponentTree(projectRootDir, projectRootDir).catch(()=>{});
}
