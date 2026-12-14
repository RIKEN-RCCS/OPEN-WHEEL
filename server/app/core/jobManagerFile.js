/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import fs from "fs-extra";
import { jobManagerJsonFilename } from "../db/db.js";

export const _internal = {
  fs,
  queues: new Map()
};

/**
 * get the job manager file of the remote host which the task's job is running on
 * @param {object} task - task component instance
 * @returns {string} - absolute path of <remotehostID>.jm.wheel.json in the project root
 */
function getJobManagerFilename(task) {
  return path.resolve(task.projectRootDir, `${task.remotehostID}.${jobManagerJsonFilename}`);
}

/**
 * update the job manager file one after another, adding and removing are not interleaved
 * @param {string} filename - job manager file
 * @param {function(object[]): object[]} update - takes the job list and returns new one
 * @returns {Promise} - resolved when the file is updated
 */
function updateJobManagerFile(filename, update) {
  const last = _internal.queues.get(filename) || Promise.resolve();
  const next = last.then(async ()=>{
    let jobs = [];
    if (await _internal.fs.pathExists(filename)) {
      try {
        const tmp = await _internal.fs.readJson(filename);
        jobs = Array.isArray(tmp) ? tmp : [];
      } catch {
        jobs = [];
      }
    }
    const newJobs = update(jobs);
    if (newJobs.length > 0) {
      await _internal.fs.writeJson(filename, newJobs, { spaces: 4 });
    } else {
      await _internal.fs.remove(filename);
    }
  });
  const settled = next.catch(()=>{});
  _internal.queues.set(filename, settled);
  settled.then(()=>{
    if (_internal.queues.get(filename) === settled) {
      _internal.queues.delete(filename);
    }
  });
  return next;
}

/**
 * check if the entry in the job manager file is the job of the task
 * a task in a parameter study has the same ID in each instance, so the working directory is also compared
 * @param {object} entry - entry in the job manager file
 * @param {object} task - task component instance
 * @returns {boolean} -
 */
function isSameJob(entry, task) {
  return entry.ID === task.ID && entry.workingDir === task.workingDir;
}

/**
 * record the job which is going to be monitored, so that the monitoring can be resumed after the
 * server is restarted (holding state, aicshud/WHEEL#1041)
 * @param {object} task - task component instance whose jobID is confirmed
 * @returns {Promise} - resolved when the job is recorded
 */
export function addJobToJobManagerFile(task) {
  //functions (e.g. emitForDispatcher) are dropped by JSON
  const entry = JSON.parse(JSON.stringify(task));
  return updateJobManagerFile(getJobManagerFilename(task), (jobs)=>{
    return [...jobs.filter((e)=>{
      return !isSameJob(e, task);
    }), entry];
  });
}

/**
 * remove the job whose monitoring is over (finished, failed or canceled)
 * the file is removed when it gets empty
 * @param {object} task - task component instance
 * @returns {Promise} - resolved when the job is removed
 */
export function removeJobFromJobManagerFile(task) {
  return updateJobManagerFile(getJobManagerFilename(task), (jobs)=>{
    return jobs.filter((e)=>{
      return !isSameJob(e, task);
    });
  });
}
