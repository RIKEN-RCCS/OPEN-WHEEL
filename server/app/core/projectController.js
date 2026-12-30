/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { beginRun, stopRun } from "../mcp/stopState.js";
import { clearComponentLogs } from "../mcp/collab_core/componentLog.js";
import path from "path";
import { readJsonGreedy } from "../core/fileUtils.js";
import { noteRunEnd } from "../mcp/runFiles.js";
import { gitResetHEAD, gitClean } from "../core/gitOperator2.js";
import { removeSsh } from "./sshManager.js";
import { removeExecuters } from "./executerManager.js";
import { removeTransferrers } from "./transferManager.js";
import { runDeferredCleanups } from "./transferrer.js";
import { cancelHoldingJobs } from "./holdingJobs.js";
import { projectJsonFilename, componentJsonFilename } from "../db/db.js";
import { setProjectState } from "../core/projectJsonFileOperator.js";
import { getProjectStateFromRoot } from "./componentStateRule.js";
import { writeComponentJson } from "./componentJsonIO.js";
import Dispatcher from "./dispatcher.js";
import { getDateString } from "../lib/utility.js";
import { getLogger } from "../logSettings.js";
import { eventEmitters } from "./global.js";

const _internal = {
  rootDispatchers: new Map(),
  eventEmitters,
  gitClean,
  gitResetHEAD,
  setProjectState,
  removeSsh,
  removeExecuters,
  removeTransferrers,
  runDeferredCleanups,
  cancelHoldingJobs
};

/**
 * release the runtime resources (SSH connections, executers, transferrers) a project run
 * accumulated - the 3-point cleanup set shared by every path that tears down a run
 * (natural completion, an external stop, or a fatal dispatch error), consolidated here so
 * every call site releases the same three things instead of each hand-rolling its own
 * subset (removeExecuters/removeTransferrers used to be missing from
 * runDispatcher()'s fatal-error path, leaking stale executer/transferrer map entries that a
 * subsequent run attempt could otherwise reuse).
 * @param {string} projectRootDir - project's root path
 */
function releaseRuntimeResources(projectRootDir) {
  _internal.removeExecuters(projectRootDir);
  _internal.removeTransferrers(projectRootDir);
  _internal.removeSsh(projectRootDir);
}
_internal.releaseRuntimeResources = releaseRuntimeResources;

/**
 * @event projectStateChanged
 * @type {object} - updated projectJson
 * @event taskStateChanged
 * @type {object} - updated task object
 * @event componentStateChanged
 * @type {object} - updated component Json
 * @event resultFilesReady
 * @type {object[]} - array of result file's url
 * @property {string} componentID - component.ID
 * @property {string} filename    - relative path from projectRoot
 * @property {string} url         - URL to view result file
 */

/**
 * update project status
 * @param {string} projectRootDir - project's root path
 * @param {string} state - status
 */
async function updateProjectState(projectRootDir, state) {
  const projectJson = await _internal.setProjectState(projectRootDir, state);
  if (projectJson) {
    const ee = _internal.eventEmitters.get(projectRootDir);
    if (ee) {
      ee.emit("projectStateChanged", projectJson);
    }
  }
}

/**
 * clean up project
 * @param {string} projectRootDir - project's root path
 * @param {string} targetDir - If this argument is specified, limit git clean operations to under this directory
 */
async function cleanProject(projectRootDir, targetDir) {
  //cleanProject is the only operation accepted while holding. the monitoring of the jobs
  //left by the previous server process is stopped
  if (!targetDir) {
    await _internal.cancelHoldingJobs(projectRootDir);
  }
  await _internal.gitResetHEAD(projectRootDir, targetDir);
  await _internal.gitClean(projectRootDir, targetDir);
  if (!targetDir || targetDir === projectRootDir) clearComponentLogs(projectRootDir);
  //project state must be updated by onCleanProject()
  //temp dirs also removed by onCleanProject()
};

/**
 * stop project run
 * @param {string} projectRootDir - project's root path
 * @param {string} reasonState - state of the component which caused this stop ("failed" or
 * "unknown"), if any. when given, it is recorded on the root dispatcher before it is torn
 * down so that the outcome it hands back to runProject() correctly reflects why the project
 * was stopped, instead of racing against the (asynchronously, sometimes later-arriving)
 * "taskCompleted" event that would normally record it.
 */
async function stopProject(projectRootDir, reasonState) {
  const rootDispatcher = _internal.rootDispatchers.get(projectRootDir);
  if (rootDispatcher) {
    if (reasonState) {
      rootDispatcher.setStateFlag(reasonState);
    }
    await stopRun(projectRootDir, rootDispatcher, ()=>{
      return rootDispatcher.remove();
    });
    _internal.rootDispatchers.delete(projectRootDir);
  }
  //deliberately do NOT discard pending deferred remote cleanups here (discarding them leaked
  //the files on the remote host forever):
  //an entry means a not-yet-executed downstream task may still need the preserved
  //remote-symlink target file on resume, and there is no way to safely tell from here
  //whether that consumer has already run. Leave the registry as-is so a later natural
  //completion (after 0+ resumes) can still process it via runDeferredCleanups().
  _internal.releaseRuntimeResources(projectRootDir);
  //project state must be updated by onStopProject()
}

/**
 * run project
 * @param {string} projectRootDir - project's root path
 * @returns {string} - project status after run
 */
async function runProject(projectRootDir) {
  if (_internal.rootDispatchers.has(projectRootDir)) {
    return new Error(`project is already running ${projectRootDir}`);
  }

  const projectJson = await readJsonGreedy(path.resolve(projectRootDir, projectJsonFilename));
  const rootWF = await readJsonGreedy(path.resolve(projectRootDir, componentJsonFilename));

  const rootDispatcher = new Dispatcher(projectRootDir,
    rootWF.ID,
    projectRootDir,
    getDateString(),
    projectJson.componentPath,
    rootWF.env);
  beginRun(projectRootDir);
  //the root workflow has no parent. "same as parent" (cleanupFlag 2) on it works as "keep files"
  //(documentMD/user_guide/_reference/4_component/01_Task.md). defaultCleanupRemoteRoot is the
  //cleanupFlag given to the root workflow of a new project (projectOperations.js)
  rootDispatcher.doCleanup = false;
  _internal.rootDispatchers.set(projectRootDir, rootDispatcher);
  clearComponentLogs(projectRootDir);

  await updateProjectState(projectRootDir, "running", projectJson);
  getLogger(projectRootDir).info("project start");

  //the state of the root workflow is the state of the project (stopped if it is not finished)
  try {
    rootWF.state = await rootDispatcher.start();
  } catch (err) {
    _internal.rootDispatchers.delete(projectRootDir);
    throw err;
  } finally {
    await noteRunEnd(projectRootDir);
  }
  const state = getProjectStateFromRoot(rootWF.state);
  getLogger(projectRootDir).info(`project ${state}`);
  await updateProjectState(projectRootDir, state, projectJson);
  await writeComponentJson(projectRootDir, projectRootDir, rootWF, true);
  _internal.rootDispatchers.delete(projectRootDir);
  //if the dispatcher settled via an external stop (stopProject() -> Dispatcher.remove() ->
  //pause()), that caller already owns this teardown once its own await on remove() finishes -
  //doing it again here races it, since start() now resolves as soon as pause() emits "stop",
  //well before its still-in-flight nested job cancellation is done using these same SSH
  //connections (job cancel of nested loops failed with "ssh instance is not registered").
  if (!rootDispatcher.stoppedExternally) {
    await _internal.runDeferredCleanups(projectRootDir);
    _internal.releaseRuntimeResources(projectRootDir);
  }
  return state;
}

export { cleanProject, runProject, stopProject, updateProjectState, releaseRuntimeResources, _internal };
