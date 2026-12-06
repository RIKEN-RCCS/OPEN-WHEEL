/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import klaw from "klaw";

import { getThreeGenerationFamily } from "../core/workflowUtil.js";
import { getLogger } from "../logSettings.js";
import { getComponentTree } from "../core/componentOperations.js";
import { projectJsonFilename, componentJsonFilename } from "../db/db.js";
import { readJsonGreedy } from "../core/fileUtils.js";
import { taskStateFilter } from "../core/taskUtil.js";
import { parentDirs } from "../core/global.js";
import { emitAll } from "./commUtils.js";
//read and send current workflow and its child and grandson
export async function sendWorkflow(cb, projectRootDir, parentComponentDir = "", clientID = null) {
  if (typeof projectRootDir !== "string") {
    getLogger(projectRootDir).error("sendWorkflow called without projectRootDir!!");
  }
  const target = path.isAbsolute(parentComponentDir) ? parentComponentDir : path.resolve(projectRootDir, parentComponentDir);
  try {
    const wf = await getThreeGenerationFamily(projectRootDir, target);
    if (wf) {
      parentDirs.set(projectRootDir, target);
      await emitAll(clientID ? clientID : projectRootDir, "workflow", wf);
    }
  } catch (e) {
    if (typeof cb !== "function") {
      throw e;
    }
    cb(e);
    return;
  }
  if (typeof cb === "function") {
    cb(true);
  }
}
export async function sendComponentTree(projectRootDir, rootDir) {
  try {
    const targetDir = path.isAbsolute(rootDir) ? rootDir : path.resolve(projectRootDir, rootDir);
    const rt = await getComponentTree(projectRootDir, targetDir);
    await emitAll(projectRootDir, "componentTree", rt);
  } catch (err) {
    if (err.code === "ENOENT") {
      getLogger(projectRootDir).error(err);
    }
  }
}
//read and send projectJson
export async function sendProjectJson(projectRootDir, argProjectJson) {
  getLogger(projectRootDir).trace("projectState: sendProjectJson", projectRootDir, argProjectJson);
  let projectJson = argProjectJson;
  if (!argProjectJson) {
    const filename = path.resolve(projectRootDir, projectJsonFilename);
    projectJson = await readJsonGreedy(filename);
  }
  getLogger(projectRootDir).trace("projectState: stat=", projectJson.state);
  await emitAll(projectRootDir, "projectJson", projectJson);
}

/**
 * recursive read component meta data and send task state tree data as list
 * Errors of the directory walk (e.g. the project is removed during the walk) are logged and
 * nothing is sent; this function does not reject because it is called from event listeners.
 * @param {string} projectRootDir - project's root path
 * @returns {Promise<void>} - resolves after the list is sent
 */
export async function sendTaskStateList(projectRootDir) {
  let jsonFiles;
  try {
    jsonFiles = await new Promise((resolve, reject)=>{
      const p = [];
      klaw(projectRootDir)
        .on("data", (item)=>{
          if (!item.path.endsWith(componentJsonFilename)) {
            return;
          }
          p.push(readJsonGreedy(item.path));
        })
        .on("error", reject)
        .on("end", ()=>{
          resolve(Promise.all(p));
        });
    });
  } catch (err) {
    getLogger(projectRootDir).warn("sendTaskStateList failed", err);
    return;
  }
  const data = jsonFiles
    .filter((e)=>{
      return e.type === "task" && Object.prototype.hasOwnProperty.call(e, "ancestorsName");
    })
    .map(taskStateFilter);
  await emitAll(projectRootDir, "taskStateList", data);
}
export async function sendResultsFileDir(projectRootDir, dir) {
  await emitAll(projectRootDir, "resultFilesReady", dir);
}
