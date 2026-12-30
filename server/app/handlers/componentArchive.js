/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { editInTurn } from "../mcp/inTurn.js";
import { bumpRevision } from "../mcp/revision.js";
"use strict";
import { notifyUser } from "../logSettings.js";
import { exportComponent } from "../core/exportComponent.js";
import { importComponent } from "../core/importComponent.js";

/**
 * handle exportComponent request
 * @param {string} projectRootDir - project's root path
 * @param {string} componentID - component ID to export
 * @param {Function} cb - callback function
 */
async function onExportComponent(projectRootDir, componentID, cb) {
  try {
    const url = await exportComponent(projectRootDir, componentID);
    cb(url);
  } catch (e) {
    notifyUser(projectRootDir, "export component failed", e);
    cb(e);
  }
}

/**
 * handle importComponent request
 * @param {string} archiveFile - path to uploaded archive file
 * @param {string} projectRootDir - project's root path
 * @param {string} targetParentID - parent component ID where to import
 * @param {object} pos - position where to place the component {x, y}
 * @param {Function} cb - callback function
 * @returns {Promise<string>} - new component ID
 */
async function onImportComponent(archiveFile, projectRootDir, targetParentID, pos, cb) {
  try {
    const newComponentID = await editInTurn(projectRootDir, async ()=>{
      const ID = await importComponent(projectRootDir, archiveFile, targetParentID, pos);
      bumpRevision(projectRootDir, "importComponent", { ID });
      return ID;
    });
    if (typeof cb === "function") {
      cb(newComponentID);
    }
    return newComponentID;
  } catch (e) {
    notifyUser(projectRootDir, "import component failed", e);
    if (typeof cb === "function") {
      cb(e);
    }
    throw e;
  }
}

export {
  onExportComponent,
  onImportComponent
};
