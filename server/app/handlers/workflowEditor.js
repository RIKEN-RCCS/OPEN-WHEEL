/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { flushEditorSaves, keepsWaitingEdits } from "../mcp/personWork.js";
import { fileLinksOf, linksOf } from "../mcp/linkEdits.js";
import { AsyncResource } from "node:async_hooks";
import path from "path";
import SBS from "simple-batch-system";
import { getLogger, notifyUser } from "../logSettings.js";
import {
  addInputFile,
  addOutputFile,
  removeInputFile,
  removeOutputFile,
  renameInputFile,
  renameOutputFile,
  toggleInputFileMandatory,
  toggleOutputFileForceCopy
} from "../core/componentFiles.js";
import {
  addLink,
  addFileLink,
  removeLink,
  removeAllLink,
  removeFileLink,
  removeAllFileLink
} from "../core/componentLinks.js";
import {
  removeComponent,
  createNewComponent,
  pasteComponent
} from "../core/componentOperations.js";
import {
  getEnv,
  replaceEnv
} from "../core/environmentVariables.js";
import { replaceWebhook } from "../core/webhook.js";
import { getProjectJson, clearImportNotChangedFlag } from "../core/projectJsonFileOperator.js";
import { getComponentDir } from "../core/componentJsonIO.js";
import { sendWorkflow, sendProjectJson, sendComponentTree } from "./senders.js";
import { convertPathSep } from "../core/pathUtils.js";
import { updateComponent, updateComponentPos } from "../core/updateComponent.js";
import { flushPendingSaves } from "./rapid.js";
import { allowedFromScreen, currentSocket } from "../mcp/editHold.js";
import { assertEditable } from "../mcp/editable.js";
import { bumpRevision } from "../mcp/revision.js";

/**@type {Map<string, SBS>} */
const projectEditQueues = new Map();

/**
 * Get or create the SBS edit queue for a project.
 * @param {string} projectRootDir - unique key identifying the project
 * @returns {SBS} the SBS instance for this project
 */
function getProjectEditQueue(projectRootDir) {
  if (!projectEditQueues.has(projectRootDir)) {
    projectEditQueues.set(projectRootDir, new SBS({ maxConcurrent: 1, name: `projectEdit:${projectRootDir}` }));
  }
  return projectEditQueues.get(projectRootDir);
}

/**
 * Enqueue an async operation for a project, ensuring serial execution per project.
 * This prevents concurrent read-modify-write races on component JSON files.
 * @param {string} projectRootDir - unique key identifying the project
 * @param {function(): Promise<void>} fn - async function to execute in the queue
 * @returns {Promise} resolves or rejects with the result of fn
 */
function enqueueProjectOperation(projectRootDir, fn) {
  return getProjectEditQueue(projectRootDir).qsubAndWait({ exec: AsyncResource.bind(fn) });
}
import { answeredEdit } from "../mcp/answeredEdit.js";

function enqueueAnsweredEdit(projectRootDir, fn) {
  return answeredEdit((exec)=>{
    return enqueueProjectOperation(projectRootDir, exec);
  }, fn);
}
export { enqueueAnsweredEdit as enqueueProjectOperation };

/**
 * Stop accepting new edit operations and wait for any in-flight operation to
 * complete.  Call startProjectEdits() when done to re-enable edits.
 * Intended for the validation phase of runProject so that validateComponents
 * reads component JSON only after all pending writes are flushed to disk.
 * @param {string} projectRootDir - project's root directory
 * @returns {Promise<void>} resolves once all in-flight operations have finished
 */
export async function stopProjectEdits(projectRootDir) {
  const queue = getProjectEditQueue(projectRootDir);
  //Submit a no-op sentinel to the END of the serial queue (maxConcurrent:1).
  //It can only run after ALL preceding edit ops complete, so awaiting it
  //guarantees all pending writes are flushed before validateComponents reads them.
  await queue.qsubAndWait({ exec: async ()=>{} }).catch(()=>{});
  queue.stop();
  //the in-app text editor's saveFile is debounced independently of this queue (see
  //rapid.js#onSaveFile), so a save that is still pending when the project starts would
  //otherwise be missed by the auto-commit taken right after this call returns
  await flushPendingSaves(projectRootDir);
}

/**
 * Re-enable edit operations after a stopProjectEdits() call.
 * @param {string} projectRootDir - project's root directory
 */
export function startProjectEdits(projectRootDir) {
  getProjectEditQueue(projectRootDir).start();
}

/**
 * Remove all waiting edit operations and wait for any in-flight operation to
 * complete.  Intended for cleanProject, which resets files to git HEAD — any
 * stale writes queued before the clean must not execute afterwards.
 * Call startProjectEdits() afterwards to re-enable edits.
 * @param {string} projectRootDir - project's root directory
 * @returns {Promise<void>} resolves once all in-flight operations have finished
 */
export async function clearProjectEdits(projectRootDir) {
  if (keepsWaitingEdits(projectRootDir)) return;
  const queue = getProjectEditQueue(projectRootDir);
  queue.stop();
  const runningIds = queue.getRunning();
  queue.clear();
  await Promise.all(runningIds.map((id)=>{
    return queue.qwait(id).catch(()=>{});
  }));
}

async function generalHandler(func, funcname, projectRootDir, parentID, needSendProjectJson, cb) {
  return enqueueProjectOperation(projectRootDir, async ()=>{
    try {
      await assertEditable(projectRootDir);
      const rt = await func();
      bumpRevision(projectRootDir, funcname, func.editDetail ?? null);
      //this edit may be the first one since the project was imported - if so, the
      //imported-project warning must not keep reappearing on every subsequent load
      const justUnflaggedImport = await clearImportNotChangedFlag(projectRootDir);
      const parentDir = await getComponentDir(projectRootDir, parentID, true);
      await sendWorkflow(cb, projectRootDir, parentDir);
      if (rt === true || needSendProjectJson || justUnflaggedImport) {
        await sendProjectJson(projectRootDir);
        await sendComponentTree(projectRootDir, projectRootDir);
      }
    } catch (e) {
      notifyUser(projectRootDir, `${funcname} failed`, e);
      cb(e);
    }
  });
}
export async function onAddInputFile(projectRootDir, ID, name, parentID, cb) {
  return generalHandler(Object.assign(addInputFile.bind(null, projectRootDir, ID, name), { editDetail: { ID, name } }), "addInputFile", projectRootDir, parentID, true, cb);
}

export async function onAddOutputFile(projectRootDir, ID, name, parentID, cb) {
  return generalHandler(Object.assign(addOutputFile.bind(null, projectRootDir, ID, name), { editDetail: { ID, name } }), "addOutputFile", projectRootDir, parentID, true, cb);
}

export async function onRemoveInputFile(projectRootDir, ID, name, parentID, cb) {
  return generalHandler(Object.assign(removeInputFile.bind(null, projectRootDir, ID, name), { editDetail: { ID, name } }), "removeInputFile", projectRootDir, parentID, true, cb);
}

export async function onRemoveOutputFile(projectRootDir, ID, name, parentID, cb) {
  return generalHandler(Object.assign(removeOutputFile.bind(null, projectRootDir, ID, name), { editDetail: { ID, name } }), "removeOutputFile", projectRootDir, parentID, true, cb);
}

export async function onRenameInputFile(projectRootDir, ID, index, newName, parentID, cb) {
  return generalHandler(Object.assign(renameInputFile.bind(null, projectRootDir, ID, index, newName), { editDetail: { ID, newName } }), "renameInputFile", projectRootDir, parentID, true, cb);
}

export async function onToggleInputFileMandatory(projectRootDir, ID, index, mandatory, parentID, cb) {
  return generalHandler(Object.assign(toggleInputFileMandatory.bind(null, projectRootDir, ID, index, mandatory), { editDetail: { ID } }), "toggleInputFileMandatory", projectRootDir, parentID, true, cb);
}

export async function onToggleOutputFileForceCopy(projectRootDir, ID, srcName, dstNode, dstName, forceCopy, parentID, cb) {
  return generalHandler(Object.assign(toggleOutputFileForceCopy.bind(null, projectRootDir, ID, srcName, dstNode, dstName, forceCopy), { editDetail: { ID, srcName, dstNode, dstName } }), "toggleOutputFileForceCopy", projectRootDir, parentID, true, cb);
}

export async function onRenameOutputFile(projectRootDir, ID, index, newName, parentID, cb) {
  return generalHandler(Object.assign(renameOutputFile.bind(null, projectRootDir, ID, index, newName), { editDetail: { ID, newName } }), "renameOutputFile", projectRootDir, parentID, true, cb);
}

/**
 * update component's properties
 * a text-editor save is debounced with the path at the time of the save (see rapid.js#onSaveFile),
 * so the saves still pending are written before the component directory is renamed
 * @param {string} projectRootDir - project's root path
 * @param {string} ID - component ID
 * @param {object} updated - updated component
 * @param {string} parentID - ID of the component shown on the client
 * @param {Function} cb - callback
 * @returns {Promise<void>} - resolves when the update is done
 */
export async function onUpdateComponent(projectRootDir, ID, updated, parentID, cb) {
  if (!await allowedFromScreen(projectRootDir, currentSocket(), [{ op: "update_component", id: ID }], cb)) return;
  const func = async ()=>{
    const componentDir = await getComponentDir(projectRootDir, ID, true);
    if (typeof updated.name === "string" && path.basename(componentDir) !== updated.name) {
      await flushPendingSaves(projectRootDir);
    }
    return updateComponent(projectRootDir, ID, updated);
  };
  return generalHandler(Object.assign(func, { editDetail: { ID } }), "updateComponent", projectRootDir, parentID, false, cb);
}
export async function onUpdateComponentPos(projectRootDir, ID, pos, parentID, cb) {
  return generalHandler(Object.assign(updateComponentPos.bind(null, projectRootDir, ID, pos), { editDetail: { ID } }), "updateComponentPos", projectRootDir, parentID, false, cb);
}
export async function onCreateNode(projectRootDir, request, parentID, cb) {
  return generalHandler(createNewComponent.bind(null, projectRootDir, convertPathSep(request.path), request.type, request.pos), "createNewComponent", projectRootDir, parentID, true, cb);
}
export async function onRemoveNode(projectRootDir, ID, parentID, cb) {
  if (!await allowedFromScreen(projectRootDir, currentSocket(), [{ op: "remove_component", id: ID }], cb)) return;
  return generalHandler(Object.assign(removeComponent.bind(null, projectRootDir, ID), { editDetail: { ID } }), "removeComponent", projectRootDir, parentID, true, cb);
}
export async function onAddLink(projectRootDir, src, dst, isElse, parentID, cb) {
  return generalHandler(Object.assign(addLink.bind(null, projectRootDir, src, dst, isElse), { editDetail: { src, dst, isElse } }), "addLink", projectRootDir, parentID, false, cb);
}
export async function onRemoveLink(projectRootDir, src, dst, isElse, parentID, cb) {
  return generalHandler(Object.assign(removeLink.bind(null, projectRootDir, src, dst, isElse), { editDetail: { src, dst, isElse } }), "removeLink", projectRootDir, parentID, false, cb);
}
export async function onRemoveAllLink(projectRootDir, componentID, parentID, cb) {
  const editDetail = { componentID };
  const func = async ()=>{
    editDetail.removed = await linksOf(projectRootDir, componentID);
    return removeAllLink(projectRootDir, componentID);
  };
  return generalHandler(Object.assign(func, { editDetail }), "removeAllLink", projectRootDir, parentID, false, cb);
}
export async function onAddFileLink(projectRootDir, srcNode, srcName, dstNode, dstName, parentID, cb) {
  return generalHandler(Object.assign(addFileLink.bind(null, projectRootDir, srcNode, srcName, dstNode, dstName), { editDetail: { srcNode, srcName, dstNode, dstName } }), "addFileLink", projectRootDir, parentID, false, cb);
}
export async function onRemoveFileLink(projectRootDir, srcNode, srcName, dstNode, dstName, parentID, cb) {
  return generalHandler(Object.assign(removeFileLink.bind(null, projectRootDir, srcNode, srcName, dstNode, dstName), { editDetail: { srcNode, srcName, dstNode, dstName } }), "removeFileLink", projectRootDir, parentID, false, cb);
}
export async function onRemoveAllFileLink(projectRootDir, componentID, inputFileName, fromChildren, parentID, cb) {
  const editDetail = { componentID };
  const func = async ()=>{
    editDetail.removed = await fileLinksOf(projectRootDir, componentID, inputFileName, fromChildren);
    return removeAllFileLink(projectRootDir, componentID, inputFileName, fromChildren);
  };
  return generalHandler(Object.assign(func, { editDetail }), "removeFileLink", projectRootDir, parentID, false, cb);
}
export async function onUpdateEnv(projectRootDir, ID, newEnv, parentID, cb) {
  return generalHandler(Object.assign(replaceEnv.bind(null, projectRootDir, ID, newEnv), { editDetail: { ID } }), "updateEnv", projectRootDir, parentID, true, cb);
}
export async function onGetEnv(projectRootDir, ID, cb) {
  try {
    const env = await getEnv(projectRootDir, ID);
    return cb(env);
  } catch (e) {
    getLogger(projectRootDir).error("getEnv failed", e);
    return cb(e);
  }
}

export async function onUpdateWebhook(projectRootDir, webhook, parentID, cb) {
  return generalHandler(replaceWebhook.bind(null, projectRootDir, webhook), "updateWebhook", projectRootDir, parentID, true, cb);
}
export async function onGetWebhook(projectRootDir, ID, cb) {
  try {
    const { webhook } = await getProjectJson(projectRootDir);
    return cb(webhook);
  } catch (e) {
    getLogger(projectRootDir).error("get webhook failed", e);
    return cb(e);
  }
}

export async function onPasteComponent(projectRootDir, copyInfo, targetParentID, pos, cb) {
  return generalHandler(async ()=>{
    await flushEditorSaves(projectRootDir);
    return pasteComponent(projectRootDir, copyInfo, targetParentID, pos);
  }, "pasteComponent", projectRootDir, targetParentID, true, cb);
}
