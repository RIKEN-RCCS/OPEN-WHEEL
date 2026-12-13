/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//holding state (aicshud/WHEEL#1041)
//a project whose jobs were being monitored when the server stopped is set to "holding" at the next
//start (startupReconciliation.js). the monitoring of the jobs recorded in the job manager files
//(jobManagerFile.js) is resumed when a client opens the workflow screen of the project, so that
//the password or passphrase of the remote host can be asked to that client. when all the jobs are
//settled, the project leaves "holding" by the same rule as the end of runProject.
import path from "path";
import fs from "fs-extra";
import { glob } from "glob";
import { remoteHost, jobManagerJsonFilename } from "../db/db.js";
import { checkRunningJobs } from "./checkRunningJobs.js";
import { registerJob, cancelJobStatusCheck } from "./jobManager.js";
import { createSsh, removeSsh } from "./sshManager.js";
import { removeTransferrers } from "./transferManager.js";
import { stageOut } from "./transferrer.js";
import { decideTaskState } from "./executerManager.js";
import { setTaskState, createStatusFile } from "./execUtils.js";
import { getProjectState, setProjectState } from "./projectJsonFileOperator.js";
import { eventEmitters } from "./global.js";
import { getDateString } from "../lib/utility.js";
import { getLogger } from "../logSettings.js";

export const _internal = {
  fs,
  glob,
  remoteHost,
  checkRunningJobs,
  registerJob,
  cancelJobStatusCheck,
  createSsh,
  removeSsh,
  removeTransferrers,
  stageOut,
  decideTaskState,
  setTaskState,
  createStatusFile,
  getProjectState,
  setProjectState,
  eventEmitters,
  getLogger,
  //projectRootDir -> { canceled, tasks }
  resuming: new Map()
};

/**
 * decide the project state after holding, by the same rule as Dispatcher._getState().
 * the server restart stopped the project from outside, so it is "stopped" unless any job is
 * unknown or failed
 * @param {string[]} states - states of the tasks whose jobs were monitored
 * @returns {string} - project state
 */
function getStateAfterHolding(states) {
  if (states.includes("unknown")) {
    return "unknown";
  }
  //a task stuck at "stage-out" is counted as failed as in Dispatcher
  if (states.includes("failed") || states.includes("stage-out")) {
    return "failed";
  }
  return "stopped";
}

/**
 * set the task state and write its status file, as Executer does when a job is over
 * @param {object} task - task component instance
 * @param {string} state - new state
 */
async function settleTask(task, state) {
  await _internal.setTaskState(task, state);
  await _internal.createStatusFile(task);
}

/**
 * monitor one job until it is over, and set the task state as Executer and executer.js do
 * (checker, manualFinishCondition, status file and stage-out). retry is not done while holding
 * @param {object} hostinfo - remote host setting
 * @param {object} task - task recorded in the job manager file
 * @param {object} entry - resuming entry of the project
 * @returns {Promise<string|null>} - task state, null if canceled
 */
async function watchJob(hostinfo, task, entry) {
  const logger = _internal.getLogger(task.projectRootDir);
  let rt;
  try {
    rt = await _internal.registerJob(hostinfo, task);
  } catch (e) {
    if (entry.canceled) {
      return null;
    }
    logger.warn(`${task.name} (job ${task.jobID}) is not finished successfully`, e);
    const state = e && e.jobStatusCheckFaild ? "unknown" : "failed";
    await settleTask(task, state);
    return state;
  }
  if (entry.canceled || rt === null) {
    return null;
  }
  task.rt = rt;
  task.endTime = getDateString(true, true);
  const { state } = await _internal.decideTaskState(task);
  await settleTask(task, state);
  if (state === "finished" && task.remotehostID !== "localhost") {
    try {
      await _internal.stageOut(task);
    } catch (e) {
      //stageOut leaves the task at "stage-out", the files are got back at the next run
      logger.warn(`${task.name}: getting files back from the remote host failed`, e);
    }
  }
  return task.state;
}

/**
 * resume the monitoring of the jobs of one remote host
 * @param {string} projectRootDir - project's root path
 * @param {string} remotehostID - ID of the remote host
 * @param {object[]} tasks - tasks whose jobs are on the host
 * @param {string} clientID - socket.io ID of the client which opened the workflow screen
 * @param {object} entry - resuming entry of the project
 * @returns {Promise<Array<string|null>>} - task states
 */
async function watchJobsOnHost(projectRootDir, remotehostID, tasks, clientID, entry) {
  const logger = _internal.getLogger(projectRootDir);
  const hostinfo = _internal.remoteHost.get(remotehostID);
  let connected = false;
  if (hostinfo) {
    try {
      await _internal.createSsh(projectRootDir, hostinfo.name, hostinfo, clientID, false);
      connected = true;
    } catch (e) {
      logger.warn(`connecting to ${hostinfo.name} failed, the jobs on it can not be checked`, e);
    }
  } else {
    logger.warn(`remote host ${remotehostID} is no longer defined, the jobs on it can not be checked`);
  }
  if (entry.canceled) {
    return [];
  }
  if (!connected) {
    return Promise.all(tasks.map(async (task)=>{
      await settleTask(task, "unknown");
      return "unknown";
    }));
  }
  return Promise.all(tasks.map((task)=>{
    return watchJob(hostinfo, task, entry);
  }));
}

/**
 * remove all the job manager files of the project
 * @param {string} projectRootDir - project's root path
 */
async function removeJobManagerFiles(projectRootDir) {
  const files = await _internal.glob(`*.${jobManagerJsonFilename}`, { cwd: projectRootDir });
  await Promise.all(files.map((e)=>{
    return _internal.fs.remove(path.resolve(projectRootDir, e));
  }));
}

/**
 * resume the monitoring of the jobs of a holding project and leave holding when all of them are settled
 * @param {string} projectRootDir - project's root path
 * @param {string} clientID - socket.io ID of the client which opened the workflow screen
 * @returns {Promise<string|null>} - project state after holding, null if nothing is done
 * (not holding, already resuming or canceled by cleanProject)
 */
export async function resumeHoldingJobs(projectRootDir, clientID) {
  if (_internal.resuming.has(projectRootDir)) {
    return null;
  }
  const entry = { canceled: false, started: false, tasks: [] };
  _internal.resuming.set(projectRootDir, entry);

  try {
    if (await _internal.getProjectState(projectRootDir) !== "holding") {
      return null;
    }
    const { tasks } = await _internal.checkRunningJobs(projectRootDir);
    if (entry.canceled) {
      return null;
    }
    entry.tasks = tasks;
    entry.started = true;
    _internal.getLogger(projectRootDir).info(`${tasks.length} jobs remaining. job check restarted`);
    const tasksOnHost = new Map();
    for (const task of tasks) {
      if (!tasksOnHost.has(task.remotehostID)) {
        tasksOnHost.set(task.remotehostID, []);
      }
      tasksOnHost.get(task.remotehostID).push(task);
    }
    const states = (await Promise.all(Array.from(tasksOnHost.entries()).map(([remotehostID, tasksOfHost])=>{
      return watchJobsOnHost(projectRootDir, remotehostID, tasksOfHost, clientID, entry);
    }))).flat();
    if (entry.canceled) {
      return null;
    }
    await removeJobManagerFiles(projectRootDir);
    const state = getStateAfterHolding(states);
    const projectJson = await _internal.setProjectState(projectRootDir, state);
    const ee = _internal.eventEmitters.get(projectRootDir);
    if (projectJson && ee) {
      ee.emit("projectStateChanged", projectJson);
    }
    _internal.getLogger(projectRootDir).info(`project ${state} (all the remaining jobs are checked)`);
    return state;
  } finally {
    //only the connections made for the monitoring are closed, a running project is not touched
    if (entry.started) {
      _internal.removeSsh(projectRootDir);
      _internal.removeTransferrers(projectRootDir);
    }
    _internal.resuming.delete(projectRootDir);
  }
}

/**
 * stop the monitoring of a holding project and remove its job manager files (cleanProject while holding)
 * @param {string} projectRootDir - project's root path
 */
export async function cancelHoldingJobs(projectRootDir) {
  const entry = _internal.resuming.get(projectRootDir);
  if (entry) {
    entry.canceled = true;

    for (const task of entry.tasks) {
      _internal.cancelJobStatusCheck(task);
    }
  }
  await removeJobManagerFiles(projectRootDir);
}
