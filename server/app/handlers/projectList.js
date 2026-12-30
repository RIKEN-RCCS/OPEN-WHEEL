/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { withoutEdits } from "../mcp/inTurn.js";
import { clearComponentLogs } from "../mcp/collab_core/componentLog.js";
import path from "path";
import fs from "fs-extra";
import { getLogger, notifyUser } from "../logSettings.js";
import { projectList, projectJsonFilename } from "../db/db.js";
import { readJsonGreedy } from "../core/fileUtils.js";
import { addProject, renameProject } from "../core/projectOperations.js";
import { removeTempd } from "../core/tempd.js";
import { discardPendingSaves } from "./rapid.js";
import { getProjectState } from "../core/projectJsonFileOperator.js";

//states in which the project is running and must be stopped before it is removed (a running project could be removed
//from the home screen without a warning)
const runningStates = ["preparing", "running"];

import { getRevision } from "../mcp/revision.js";
const getAllProject = async ()=>{
  const pj = await Promise.all(projectList.getAll().map(async (v)=>{
    let rt;
    try {
      const editRevision = getRevision(v.path);
      const projectJson = await readJsonGreedy(path.join(v.path, projectJsonFilename));
      projectJson.editRevision = editRevision;
      rt = Object.assign(projectJson, v);
    } catch {
      getLogger().warn(v, "read failed remove from the list");
      projectList.remove(v.id);
      rt = null;
    }
    return rt;
  }));

  return pj.filter((e)=>{
    return e !== null;
  });
};
const sendProjectListIfExists = async (socket, cb)=>{
  try {
    const pjList = await getAllProject();
    if (pjList) {
      socket.emit("projectList", pjList);
    }
  } catch {
    cb(false);
    return;
  }
  cb(true);
};
const projectListAdaptor = async (socket, cb, asyncFunc)=>{
  try {
    await asyncFunc();
  } catch (e) {
    cb(e);
    return;
  }
  await sendProjectListIfExists(socket, cb);
};
//return projectlist via call back routine
export const onGetProjectList = async (socket, cb)=>{
  const pjList = await getAllProject();
  if (!pjList) {
    return cb(false);
  }
  return cb(pjList);
};
export const onReorderProjectList = async (socket, orderList, cb)=>{
  await projectListAdaptor(socket, cb, projectList.reorder.bind(projectList, orderList));
};
export const onRemoveProjectsFromList = async (socket, ids, cb)=>{
  await projectListAdaptor(socket, cb, projectList.removeMany.bind(projectList, ids));
};
export const onRemoveProjects = async (socket, ids, cb)=>{
  //nothing is removed if any of them is running
  const running = [];
  for (const id of ids) {
    const target = projectList.get(id);
    try {
      if (target && runningStates.includes(await getProjectState(target.path))) {
        running.push(target.path);
      }
    } catch (e) {
      //a project which can not be read is not running
      getLogger().debug("read project state failed", target?.path, e);
    }
  }
  if (running.length > 0) {
    notifyUser(null, `running project can not be removed. stop it first: ${running.join(", ")}`);
    await sendProjectListIfExists(socket, ()=>{});
    return cb(false);
  }
  //before withoutEdits(), which writes the pending saves
  ids.forEach((id)=>{
    const target = projectList.get(id);
    if (target) discardPendingSaves(target.path);
  });
  await projectListAdaptor(socket, cb, ()=>{
    return withoutEdits(ids.map((id)=>{
      return projectList.get(id).path;
    }), async ()=>{
      await Promise.all(
        ids.map((id)=>{
          const target = projectList.get(id);
          const projectRootDir = target.path;
          clearComponentLogs(projectRootDir);
          discardPendingSaves(projectRootDir);
          return Promise.all([
            removeTempd(projectRootDir, "viewer"),
            removeTempd(projectRootDir, "download"),
            fs.remove(projectRootDir)]);
        })
      );
      await projectList.removeMany(ids);
    });
  });
};
export const onAddProject = async (socket, projectDir, description, cb)=>{
  await projectListAdaptor(socket, cb, addProject.bind(null, projectDir, description));
};
import { editFromHome } from "../mcp/homeEdits.js";
export const onRenameProject = async (socket, id, newName, oldDir, snapshot, cb)=>{
  if (typeof snapshot === "function") {
    cb = snapshot;
    snapshot = undefined;
  }
  await projectListAdaptor(socket, (result)=>{
    return cb(result === true);
  }, ()=>{
    return editFromHome(oldDir, id, "renameProject", ()=>{
      return renameProject(id, newName, oldDir);
    }, snapshot);
  });
};
