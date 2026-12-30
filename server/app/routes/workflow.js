/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import { projectJsonFilename } from "../db/db.js";
import { readProject } from "../core/projectOperations.js";
import { readComponentJson } from "../core/componentJsonIO.js";
import { baseURL } from "../core/global.js";
import { sendPage } from "../mcp/pageScripts.js";

export async function get(req, res) {
  //accept GET method only for reload case
  if (!req.cookies || !req.cookies.rootDir) {
    return;
  }
  res.cookie("socketIOPath", baseURL);
  sendPage(req, res, "workflow");
}
export async function post(req, res) {
  const projectRootDir = req.body.project;
  const newProjectRootDir = await readProject(projectRootDir);
  if (!newProjectRootDir) {
    return;
  }
  const { ID } = await readComponentJson(newProjectRootDir);
  res.cookie("root", ID);
  res.cookie("rootDir", newProjectRootDir);
  res.cookie("project", path.resolve(newProjectRootDir, projectJsonFilename));
  res.cookie("socketIOPath", baseURL);
  sendPage(req, res, "workflow");
}
