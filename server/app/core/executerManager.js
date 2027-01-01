/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import * as remoteShell from "../mcp/collab_core/remoteShell.js";
import { isStoppedTask } from "../mcp/stopWrites.js";
import { neverSent, submitFailure } from "../mcp/submission.js";
import { observeRemote, observeTask } from "../mcp/collab_core/componentLog.js";
import { recordConditionIssue } from "../mcp/collab_core/componentLog.js";
import { spawnJob } from "../mcp/collab_core/localJob.js";
import { jobEnvironment } from "../mcp/collab_core/jobEnvironment.js";
import path from "path";
import childProcess from "child_process";
import axios from "axios";
import { getAccessToken } from "./webAPI.js";
import SBS from "simple-batch-system";
import { remoteHost, jobScheduler, numLocalJob, defaultTaskRetryCount } from "../db/db.js";
import { addX } from "./fileUtils.js";
import { evalCondition } from "./dispatchUtils.js";
import { getDateString } from "../lib/utility.js";
import { getSsh, getSshHostinfo } from "./sshManager.js";
import { setTaskState, createStatusFile } from "./execUtils.js";
import { registerJob } from "./jobManager.js";
import { addJobToJobManagerFile, removeJobFromJobManagerFile } from "./jobManagerFile.js";
import { loggerWrapper } from "../logSettings.js";

const _internal = {
  childProcess,
  createExecuter,
  evalCondition,
  executers: new Map(),
  getSshHostinfo,
  jobScheduler,
  numLocalJob,
  remoteHost,
  getStepjobHeadDeferred,
  stepjobHeadDeferreds: new Map(),
  registerJob,
  addJobToJobManagerFile,
  removeJobFromJobManagerFile
};

/**
 * get (creating if absent) the deferred promise a stepjobTask chain's children wait on
 * before submitting, resolved once the chain's head task's job ID is confirmed
 * @param {string} key - `${projectRootDir}-${stepjobContainerID}`
 * @returns {object} - { promise, resolve, reject }
 */
function getStepjobHeadDeferred(key) {
  if (!_internal.stepjobHeadDeferreds.has(key)) {
    let resolve, reject;
    const promise = new Promise((res, rej)=>{
      resolve = res;
      reject = rej;
    });
    _internal.stepjobHeadDeferreds.set(key, { promise, resolve, reject });
  }
  return _internal.stepjobHeadDeferreds.get(key);
}

/**
 * determine if job submission failed due to limitation or not
 * @param {object} JS - Jobscheduler.json's entry
 * @param {number} rt - rt of submit command
 * @param {string} outputText - output message from submit command
 * @returns {boolean} -
 */
function isExceededLimit(JS, rt, outputText) {
  if (Array.isArray(JS.exceededRtList) && JS.exceededRtList.includes(rt)) {
    return true;
  }
  if (JS.reExceededLimitError) {
    const re = new RegExp(JS.reExceededLimitError, "m");
    return re.test(outputText);
  }
  return false;
}

/**
 * make source command for remote execution
 * @param {object} task - task component instance
 * @returns {string} - source command string
 */
function source(task) {
  if (typeof task.sourceScript === "undefined" || task.sourceScript === null || task.sourceScript.length === 0) {
    return "";
  }
  return `&& source ${remoteShell.options(task.sourceScript, "The source script")}`;
}

/**
 * convert env object to cmandline string
 * @param {object} task - task component instance
 * @returns {string} -
 */
function makeEnv(task) {
  if (typeof task.env === "undefined" || Object.keys(task.env).length === 0) {
    return "";
  }
  return remoteShell.environment(task.env);
}

/**
 * make part of submit command line about queue argument
 * @param {object} task - task component instance
 * @param {object} JS - Jobscheduler.json's entry
 * @param {string[]} queues - array of available queue names
 * @returns {string} -
 */
function makeQueueOpt(task, JS, queues) {
  if (!Array.isArray(queues) || queues.length === 0) {
    return "";
  }

  let queue = queues.find((e)=>{
    return task.queue === e;
  });
  if (typeof queue === "undefined") {
    queue = queues[0];
  }

  //queue can be empty string "", we do not use queue opt in such case
  return queue.length === 0 ? "" : ` ${JS.queueOpt}${remoteShell.word(queue, "The queue")}`;
}

/**
 * make stepjob option
 * @param {object} task - task component instance
 * @returns {*} - stepjob option
 */
function makeStepOpt(task) {
  if (task.type !== "stepjobTask") {
    return "";
  }
  const stepjob = "--step --sparam";
  const inQuotes = (text)=>{
    return remoteShell.inQuotes(text, "The dependency");
  };
  const jobName = `jnam=${task.parentName}`;
  const stepNum = `sn=${task.stepnum}`;
  const dependencyForm = `${task.dependencyForm}`;
  return task.useDependency ? `${stepjob} ${inQuotes(`${jobName},${stepNum},${dependencyForm}`)}` : `${stepjob} ${inQuotes(`${jobName},${stepNum}`)}`;
}

/**
 * make bulkjob option
 * @param {object} task - task component instance
 * @returns {*} - bulkjob option
 */
function makeBulkOpt(task) {
  if (task.type !== "bulkjobTask") {
    return "";
  }
  const bulkjob = "--bulk --sparam";
  const startBulkNumber = task.startBulkNumber;
  const endBulkNumber = task.endBulkNumber;
  return `${bulkjob} ${remoteShell.inQuotes(`${startBulkNumber}-${endBulkNumber}`, "The bulk numbers")}`;
}

/**
 * decide task state by condition check script
 * @param {object} task - task component instance
 * @returns {number | boolean} -
 */
async function decideFinishState(task) {
  let rt = false;
  try {
    const env = Object.assign({}, task.env || {});
    //Use checkerRt if available, otherwise use task.rt
    const effectiveRt = (task.checkerRt !== null && typeof task.checkerRt !== "undefined") ? task.checkerRt : task.rt;
    env.WHEEL_TASK_RT = effectiveRt;
    env.wheelTaskRT = effectiveRt;
    rt = await _internal.evalCondition(task.projectRootDir, task.condition, task.workingDir, env);
  } catch (error) {
    recordConditionIssue(task.projectRootDir, task.ID, error, "manualFinishCondition");
    loggerWrapper.logInfo(task.projectRootDir, task.workingDir, "manualFinishCondition is set but exception occurred while evaluting it.");
    return false;
  }
  return rt;
}

/**
 * run checker script to determine task state
 * @param {object} task - task component instance
 * @returns {number} - exit code of checker script
 */
async function runChecker(task) {
  if (!task.checker) {
    return null;
  }

  const onRemote = task.remotehostID !== "localhost";

  if (onRemote) {
    const ssh = getSsh(task.projectRootDir, task.remotehostID);
    const cmd = `cd ${remoteShell.place(task.remoteWorkingDir)} && ./${remoteShell.word(task.checker, "The checker")}`;
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "exec checker (remote)", cmd);

    const rt = await ssh.exec(cmd, 0, (data)=>{
      loggerWrapper.logSSHout(task.projectRootDir, task.workingDir, data);
    });
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "checker (remote) done. rt =", rt);
    return rt;
  } else {
    const script = path.resolve(task.workingDir, task.checker);

    const options = {
      cwd: task.workingDir,
      env: jobEnvironment(task.workingDir, task.env),
      shell: true
    };

    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "exec checker (local)", script);
    const rt = await promisifiedSpawn(task, script, options, "checker");
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "checker (local) done. rt =", rt);
    return rt;
  }
}
async function needsRetry(task, checkerRt) {
  if (checkerRt?.submissionUnclear) return false;
  if ((typeof task.retry === "undefined" || task.retry === null)
    && (typeof task.retryCondition === "undefined" || task.retryCondition === null)) {
    return false;
  }
  let rt = false;
  if (typeof task.retryCondition === "undefined" || task.retryCondition === null) {
    return Number.isInteger(task.retry) && task.retry > 0;
  }
  try {
    const env = Object.assign({}, task.env || {});

    //Use checkerRt if available, otherwise use task.rt
    const actualCheckerRt = checkerRt !== undefined ? checkerRt : task.checkerRt;
    const effectiveRt = (actualCheckerRt !== null && typeof actualCheckerRt !== "undefined") ? actualCheckerRt : task.rt;

    env.WHEEL_TASK_RT = effectiveRt;
    env.wheelTaskRT = effectiveRt;

    rt = await _internal.evalCondition(task.projectRootDir, task.retryCondition, task.workingDir, env, task.remotehostID === "localhost" ? task : undefined);
  } catch (error) {
    recordConditionIssue(task.projectRootDir, task.ID, error, "retryCondition");
    loggerWrapper.logInfo(task.projectRootDir, task.workingDir, "retryCondition is set but exception occurred while evaluting it. so give up retring");
    return false;
  }
  if (rt) {
    loggerWrapper.logInfo(task.projectRootDir, task.workingDir, "failed but retring");
  }
  return rt;
}

/**
 * decide the state of the task whose execution (or job) is over, by the checker script,
 * manualFinishCondition or the return code
 * @param {object} task - task component instance whose rt is set
 * @returns {Promise<{state: string, checkerRt: number|null}>} - "finished" or "failed", and the checker's return code
 */
async function decideTaskState(task) {
  //run checker script if specified
  let checkerRt = null;
  if (task.checker) {
    try {
      checkerRt = await runChecker(task);
      task.checkerRt = checkerRt;
    } catch (e) {
      loggerWrapper.logWarn(task.projectRootDir, task.workingDir, "checker script execution failed", e);
    }
  }

  let state;
  if (task.checker && checkerRt !== null) {
    state = checkerRt === 0 ? "finished" : "failed";
  } else if (task.manualFinishCondition) {
    state = await decideFinishState(task) ? "finished" : "failed";
  } else {
    state = task.rt === 0 ? "finished" : "failed";
  }
  return { state, checkerRt };
}

/**
 * monitor the job until it is over, recording it in the job manager file while it is monitored
 * so that the monitoring can be resumed after the server is restarted (holding state: a project whose jobs were monitored when the server stopped)
 * @param {object} hostinfo - target host information object
 * @param {object} task - task component instance whose jobID is confirmed
 * @returns {Promise<number|null>} - return value of registerJob
 */
async function monitorJob(hostinfo, task) {
  await _internal.addJobToJobManagerFile(task);

  try {
    return await observeRemote(task, "job", ()=>{
      return _internal.registerJob(hostinfo, task);
    });
  } finally {
    await _internal.removeJobFromJobManagerFile(task);
  }
}

class Executer {
  constructor(hostinfo, isJob) {
    this.hostinfo = hostinfo;
    const maxNumJob = getMaxNumJob(hostinfo);
    const hostname = hostinfo != null ? hostinfo.host : null;
    //execution interval of the remote host setting; 5 seconds for jobs and 1 second for tasks by default
    const execInterval = Number.isFinite(hostinfo?.execInterval) ? hostinfo.execInterval : (isJob ? 5 : 1);
    this.batch = new SBS({
      exec: async (task)=>{
        if (isStoppedTask(task)) return;
        task.startTime = getDateString(true, true);

        try {
          task.rt = await this.exec(task);
        } catch (e) {
          if (e.jobStatusCheckFaild) {
            await setTaskState(task, "unknown");
          } else {
            await setTaskState(task, "failed");
          }
          return Promise.reject(e);
        }
        //prevent to overwrite killed task's property
        if (task.state === "not-started") {
          return Promise.resolve();
        }

        //record job finished time
        task.endTime = getDateString(true, true);

        const { state, checkerRt } = await decideTaskState(task);
        //exec useualy returns task.state but to use it in retry function
        //to use task in retry function, exec() will be rejected with task object if failed
        //
        //"failed" must not be notified while the task is going to be retried, because
        //the project is stopped immediately when a failed task is notified
        //(if all retries are consumed, the state will be set in submit())
        if (this.isLocal && task.state === "not-started") return;
        const retry = state === "failed" && !(this.isLocal && (task.retry === 0 || task.retry === "0")) && await needsRetry(task, checkerRt);
        if (this.isLocal && task.state === "not-started") return;
        if (retry) return Promise.reject(task);
        await setTaskState(task, state);
        return state;
      },
      maxConcurrent: maxNumJob,
      interval: execInterval * 1000,
      name: `executer-${hostname ? hostname : "localhost"}-${this.JS === null ? "task" : "Job"}`
    });

    this.stop = this.batch.stop;
    this.start = this.batch.start;
  }

  get isLocal() {
    return false;
  }

  async submit(task) {
    const job = {
      args: task,
      maxRetry: task.retry || defaultTaskRetryCount,
      retry: false
    };

    //simple-batch-system calls retry() with the rejected value (the task object itself), which must
    //not be taken as the return value of the checker (WHEEL_TASK_RT became the task object on the
    //second evaluation)
    job.retry = (reason)=>{
      if (reason?.submissionUnclear) return false;
      return needsRetry(task);
    };
    task.sbsID = this.batch.qsub(job);
    if (task.sbsID !== null) {
      await setTaskState(task, "waiting");
    }
    const tmp = async ()=>{
      try {
        await this.batch.qwait(task.sbsID);
      } catch (e) {
        //all retries are consumed or retry is not possible. the task is finally failed
        if (!["failed", "unknown"].includes(task.state)) {
          await setTaskState(task, "failed");
        }
        throw e;
      } finally {
        await createStatusFile(task);
        loggerWrapper.logTrace(task.projectRootDir, task.workingDir, task.state);
      }
    };
    return tmp();
  }

  cancel(task) {
    return this.batch.qdel(task.sbsID);
  }

  setMaxNumJob(v) {
    this.batch.maxConcurrent = v;
  }

  setExecInterval(v) {
    this.batch.interval = v * 1000;
  }
}

class RemoteJobExecuter extends Executer {
  constructor(hostinfo, isJob) {
    super(hostinfo, isJob);
    this.queues = hostinfo != null ? hostinfo.queue : null;
    this.JS = hostinfo != null ? _internal.jobScheduler[hostinfo.jobScheduler] : null;
    this.grpName = hostinfo != null ? hostinfo.grpName : null;
  }

  setJS(v) {
    this.JS = v;
  }

  setQueues(v) {
    this.queues = v;
  }

  setGrpName(v) {
    this.grpName = v;
  }

  async exec(task) {
    const hostinfo = _internal.getSshHostinfo(task.projectRootDir, task.remotehostID);
    const submitOpt = remoteShell.options(task.submitOption, "The submit options");
    const submitCmd = `cd ${remoteShell.place(task.remoteWorkingDir)} ${source(task)} && ${makeEnv(task)} ${this.JS.submit} ${makeQueueOpt(task, this.JS, this.queues)} ${makeStepOpt(task)} ${makeBulkOpt(task)} ${submitOpt} ./${remoteShell.word(task.script, "The script")}`;
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "submitting job (remote):", submitCmd);
    await setTaskState(task, "running");
    const ssh = getSsh(task.projectRootDir, task.remotehostID);

    let outputText = "";
    delete task.submission;
    let rt;
    try {
      rt = await ssh.exec(submitCmd, 60, (data)=>{
        outputText += data;
      });
    } catch (err) {
      return Promise.reject(submitFailure(task, this.JS, { err, output: outputText }));
    }
    if (isExceededLimit(this.JS, rt, outputText)) {
      this.batch.originalMaxConcurrent = this.batch.maxConcurrent;
      this.batch.maxConcurrent = this.batch.maxConcurrent - 1;
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "max numJob is reduced to", this.batch.maxConcurrent);
      loggerWrapper.logTrace(task.projectRootDir, task.workingDir, "exceed job submit limit", outputText);
      task.forceRetry = true;
      return Promise.reject(task);
    }
    if ([255].includes(rt) && neverSent(outputText)) {
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `recoverable error occurred (${rt})`);
      task.forceRetry = true;
      return Promise.reject(task);
    }
    if (rt !== 0) {
      return Promise.reject(submitFailure(task, this.JS, { rt, output: outputText }));
    }
    if (this.batch.originalMaxConcurrent && this.batch.originalMaxConcurrent > this.batch.maxConcurrent) {
      this.batch.maxConcurrent = this.batch.maxConcurrent + 1;
    }
    if (this.batch.originalMaxConcurrent && this.batch.originalMaxConcurrent === this.batch.maxConcurrent) {
      delete this.batch.originalMaxConcurrent;
    }
    const re = new RegExp(this.JS.reJobID, "m");
    const result = re.exec(outputText);
    if (result === null || result[1] === null) {
      return Promise.reject(submitFailure(task, this.JS, { rt, output: outputText }));
    }
    const jobID = result[1];
    task.jobID = jobID;
    loggerWrapper.logInfo(task.projectRootDir, task.workingDir, "submit success:", submitCmd, ",", jobID);
    task.jobSubmittedTime = getDateString(true, true);
    //a stepjobTask chain's head just got its job ID confirmed - real Fugaku testing showed
    //submitting a child's --step before this point (even just after the head starts running,
    //not yet submitted) can race with the head's own pjsub and get rejected outright, so
    //StepjobTaskExecuter (children) waits on this before submitting its own job
    if (task.type === "stepjobTask" && task.previous.length === 0) {
      _internal.getStepjobHeadDeferred(`${task.projectRootDir}-${task.parent}`).resolve(jobID);
    }
    return monitorJob(hostinfo, task);
  }
}

//stepjobTask's job-scheduler-side chaining (--step, see makeStepOpt()) means the scheduler -
//not WHEEL - enforces execution order between steps, so this queue must not throttle
//submission the way the regular per-host job queue intentionally does. Only non-head
//stepjobTasks (task.previous.length > 0) are routed here - the chain's head is routed to
//an ordinary RemoteJobExecuter instead, so it stays maxNumJob-throttled like any other
//job-scheduler task (see getExecutersKey()/createExecuter()).
class StepjobTaskExecuter extends RemoteJobExecuter {
  constructor(hostinfo) {
    super(hostinfo, true);
    this.batch.maxConcurrent = Number.MAX_SAFE_INTEGER;
    this._cancelSignals = new Map(); //sbsID -> resolve fn, lets cancel() interrupt the wait in exec()
  }

  setMaxNumJob() {
    //intentionally a no-op: register()'s reuse path calls this on every re-registration
    //with the host's numJob-derived cap, which must not be applied to this queue
  }

  //wait until the chain's head task's job ID is confirmed (see RemoteJobExecuter.exec())
  //before this child submits its own. dispatcher never awaits task execution (fire-and-forget,
  //so canceled tasks aren't left blocked forever inside it) - this wait mirrors that guarantee
  //via cancel() below instead, since it lives entirely inside this executer rather than in
  //the dispatcher.
  async exec(task) {
    const key = `${task.projectRootDir}-${task.parent}`;
    const canceled = await Promise.race([
      _internal.getStepjobHeadDeferred(key).promise.then(()=>{
        return false;
      }),
      new Promise((resolve)=>{
        this._cancelSignals.set(task.sbsID, ()=>{
          resolve(true);
        });
      })
    ]);
    this._cancelSignals.delete(task.sbsID);
    if (canceled) {
      const err = new Error("canceled while waiting for stepjob chain's head job to be submitted");
      err.canceled = true;
      return Promise.reject(err);
    }
    return super.exec(task);
  }

  cancel(task) {
    const signal = this._cancelSignals.get(task.sbsID);
    if (typeof signal === "function") {
      signal();
    }
    return super.cancel(task);
  }
}

class RemoteJobWebAPIExecuter extends Executer {
  constructor(hostinfo, isJob) {
    super(hostinfo, isJob);
    this.queues = hostinfo != null ? hostinfo.queue : null;
    this.JS = hostinfo != null ? _internal.jobScheduler[hostinfo.jobScheduler] : null;
    this.grpName = hostinfo != null ? hostinfo.grpName : null;
  }

  setJS(v) {
    this.JS = v;
  }

  setQueues(v) {
    this.queues = v;
  }

  setGrpName(v) {
    this.grpName = v;
  }

  async exec(task) {
    const hostinfo = _internal.getSshHostinfo(task.projectRootDir, task.remotehostID);
    const queueURL = "https://api.fugaku.r-ccs.riken.jp/queue/computer/";
    const accessToken = getAccessToken(task.remotehostID);
    if (accessToken === null) {
      const err = new Error("accessToken not found");
      return Promise.reject(err);
    }

    //const submitOpt = task.submitOption ? task.submitOption : "";
    //const submitCmd = `cd ${task.remoteWorkingDir} && ${makeEnv(task)} ${this.JS.submit} ${makeQueueOpt(task, this.JS, this.queues)} ${makeStepOpt(task)} ${makeBulkOpt(task)} ${submitOpt} ./${task.script}`;
    //
    const request = {
      jobfile: `${task.remoteWorkingDir}/${task.script}`,
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    };
    const response = await axios.post(queueURL, request);

    const outputText = response.data.output;
    if (response.status !== 200) {
      const err = new Error("submit command failed");
      err.jobfile = request.jobfile;
      err.status = response.status;
      err.outputText = outputText;
      return Promise.reject(err);
    }

    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "submitting job (by webAPI)");
    await setTaskState(task, "running");
    if (isExceededLimit(this.JS, null, outputText)) {
      this.batch.originalMaxConcurrent = this.batch.maxConcurrent;
      this.batch.maxConcurrent = this.batch.maxConcurrent - 1;
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "max numJob is reduced to", this.batch.maxConcurrent);
      loggerWrapper.logTrace(task.projectRootDir, task.workingDir, "exceed job submit limit", outputText);
      task.forceRetry = true;
      return Promise.reject(task);
    }
    if (this.batch.originalMaxConcurrent && this.batch.originalMaxConcurrent > this.batch.maxConcurrent) {
      this.batch.maxConcurrent = this.batch.maxConcurrent + 1;
    }
    if (this.batch.originalMaxConcurrent && this.batch.originalMaxConcurrent === this.batch.maxConcurrent) {
      delete this.batch.originalMaxConcurrent;
    }
    const re = new RegExp(this.JS.reJobID, "m");
    const result = re.exec(outputText);
    if (result === null || result[1] === null) {
      const err = new Error("get jobID failed");
      err.jobfile = request.jobfile;
      err.outputText = outputText;
      return Promise.reject(err);
    }
    const jobID = result[1];
    task.jobID = jobID;
    loggerWrapper.logInfo(task.projectRootDir, task.workingDir, "submit success:", request.jobfile, ",", jobID);
    task.jobSubmittedTime = getDateString(true, true);
    return monitorJob(hostinfo, task);
  }
}

class RemoteTaskExecuter extends Executer {
  constructor(hostinfo, isJob) {
    super(hostinfo, isJob);
  }

  async exec(task) {
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "prepare done");
    await setTaskState(task, "running");
    const cmd = `cd ${remoteShell.place(task.remoteWorkingDir)} && ${makeEnv(task)} ./${remoteShell.word(task.script, "The script")}`;
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "exec (remote)", cmd);

    //if exception occurred in ssh.exec, it will be catched in caller
    const ssh = getSsh(task.projectRootDir, task.remotehostID);
    const rt = await observeRemote(task, "task", (count)=>{
      return ssh.exec(cmd, 0, (data)=>{
        count(data);
        loggerWrapper.logSSHout(task.projectRootDir, task.workingDir, data);
      });
    });
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "(remote) done. rt =", rt);
    return rt;
  }
}

/**
 * promise version of child_process.spawn for task component
 * @param {object} task - task component instance
 * @param {string} script - script filename to be spawned
 * @param {object} options - option object for child_process.spawn
 * @returns {Promise} - resolved when spawed script is done
 */
function promisifiedSpawn(task, script, options, role = "task") {
  return new Promise((resolve, reject)=>{
    const cp = spawnJob(_internal.childProcess.spawn, task.projectRootDir, script, [], options, true);
    observeTask(task, cp, role);

    cp.stdout.on("data", (data)=>{
      loggerWrapper.logStdout(task.projectRootDir, task.workingDir, data.toString());
    });
    cp.stderr.on("data", (data)=>{
      loggerWrapper.logStderr(task.projectRootDir, task.workingDir, data.toString());
    });
    cp.on("error", (err)=>{
      cp.removeAllListeners("exit");
      reject(err);
    });
    cp.on("exit", (rt)=>{
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "exec finished rt =", rt);
      resolve(rt);
    });
    task.handler = cp;
  });
}

class LocalTaskExecuter extends Executer {
  constructor(hostinfo, isJob) {
    super(hostinfo, isJob);
  }

  get isLocal() {
    return true;
  }

  async exec(task) {
    await setTaskState(task, "running");
    const script = path.resolve(task.workingDir, task.script);
    await addX(script);

    const options = {
      cwd: task.workingDir,
      env: jobEnvironment(task.workingDir, task.env),
      shell: true
    };
    return promisifiedSpawn(task, script, options);
  }
}

/**
 * get executers key from task property
 * @param {object} task - task component instance
 * @returns {string} - key string
 */
function getExecutersKey(task) {
  const isStepjobChild = task.type === "stepjobTask" && task.previous.length > 0;
  const stepjobSuffix = isStepjobChild ? "-stepjob" : "";
  return `${task.projectRootDir}-${task.remotehostID}-${task.useJobScheduler}${stepjobSuffix}`;
}

/**
 * @param {object} hostinfo - one of the ssh connection setting in remotehost json
 * @returns {number} - max number of job allowed on this host
 */
function getMaxNumJob(hostinfo) {
  if (hostinfo === null) {
    return _internal.numLocalJob;
  }
  if (!Number.isNaN(parseInt(hostinfo.numJob, 10))) {
    return Math.max(parseInt(hostinfo.numJob, 10), 1);
  }
  return 1;
}

/**
 * create executer instance
 * @param {object} task - task component instance
 * @param {object} hostinfo - one of the ssh connection setting in remotehost json
 * @returns {object} - executer object
 */
function createExecuter(task, hostinfo) {
  loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "createExecuter called");
  const onRemote = task.remotehostID !== "localhost";
  if (task.useJobScheduler && typeof _internal.jobScheduler[hostinfo.jobScheduler] === "undefined") {
    const err = new Error("illegal job Scheduler specifies");
    err.task = task.name;
    err.useJobScheduler = task.useJobScheduler;
    err.hostinfo = hostinfo;
    loggerWrapper.notifyUser(task.projectRootDir, `[${task.name}] job scheduler "${hostinfo.jobScheduler}" of host "${task.host}" is not defined in jobScheduler.json`);
    throw err;
  }
  if (onRemote) {
    if (hostinfo.useWebAPI) {
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `create new executer for ${task.host} with web API`);
      return new RemoteJobWebAPIExecuter(hostinfo, true);
    }
    if (task.type === "stepjobTask" && task.previous.length > 0) {
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `create new executer for ${task.host} for stepjobTask`);
      return new StepjobTaskExecuter(hostinfo);
    }
    if (task.useJobScheduler) {
      loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `create new executer for ${task.host} with job scheduler`);
      return new RemoteJobExecuter(hostinfo, true);
    }
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `create new executer for ${task.host} without job scheduler`);
    return new RemoteTaskExecuter(hostinfo, false);
  }
  loggerWrapper.logDebug(task.projectRootDir, task.workingDir, "create new executer for localhost");
  return new LocalTaskExecuter(hostinfo, false);
}

/**
 * submit task to executer
 * @param {object} task - task component instance
 * @returns {Promise} -
 */
async function register(task) {
  const onRemote = task.remotehostID !== "localhost";
  const hostinfo = onRemote ? _internal.getSshHostinfo(task.projectRootDir, task.remotehostID) : null;

  let executer;
  if (_internal.executers.has(getExecutersKey(task))) {
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `reuse existing executer for ${task.host} ${task.useJobScheduler ? "with" : "without"} job scheduler`);
    executer = _internal.executers.get(getExecutersKey(task));
    const maxNumJob = getMaxNumJob(hostinfo);
    executer.setMaxNumJob(maxNumJob);
    if (task.useJobScheduler) {
      const JS = Object.keys(_internal.jobScheduler).includes(hostinfo.jobScheduler) ? _internal.jobScheduler[hostinfo.jobScheduler] : null;
      if (JS === null) {
        const err = new Error("illegal job scheduler");
        err.task = task;
        err.JS = hostinfo.jobScheduler;
        throw err;
      }
      executer.setJS(JS);
      const queues = hostinfo != null ? hostinfo.queue : null;
      executer.setQueues(queues);
      const grpName = hostinfo != null ? hostinfo.grpName : null;
      executer.setGrpName(grpName);
    }
  } else {
    loggerWrapper.logDebug(task.projectRootDir, task.workingDir, `create new executer for ${task.host} ${task.useJobScheduler ? "with" : "without"} job scheduler`);
    executer = _internal.createExecuter(task, hostinfo);
    _internal.executers.set(getExecutersKey(task), executer);
  }
  return executer.submit(task);
}

/**
 * cancel running or waiting tasks
 * @param {object} task - task component instance
 * @returns {Promise} - resolved when cancel task is done
 * task component is defined in workflowComponent.js
 */
function cancel(task) {
  if (!Object.prototype.hasOwnProperty.call(task, "sbsID")) {
    return false;
  }
  task.remotehostID = _internal.remoteHost.getID("name", task.host) || "localhost";
  const executer = _internal.executers.get(getExecutersKey(task));
  if (typeof executer === "undefined") {
    loggerWrapper.logWarn(task.projectRootDir, task.workingDir, `executer for ${task.remotehostID} ${task.useJobScheduler ? "with" : "without"} job scheduler is not found`);
    return false;
  }
  return executer.cancel(task);
}

/**
 * remove all executer class instance from DB
 * @param {string} projectRootDir - project's root path
 */
function removeExecuters(projectRootDir) {
  const keysToRemove = Array.from(_internal.executers.keys()).filter((key)=>{
    return key.startsWith(projectRootDir);
  });
  keysToRemove.forEach((key)=>{
    _internal.executers.delete(key);
  });
  const deferredKeysToRemove = Array.from(_internal.stepjobHeadDeferreds.keys()).filter((key)=>{
    return key.startsWith(projectRootDir);
  });
  deferredKeysToRemove.forEach((key)=>{
    _internal.stepjobHeadDeferreds.delete(key);
  });
}

export {
  register,
  cancel,
  removeExecuters,
  isExceededLimit,
  makeQueueOpt,
  makeEnv,
  makeStepOpt,
  makeBulkOpt,
  decideFinishState,
  decideTaskState,
  needsRetry,
  runChecker,
  promisifiedSpawn,
  getExecutersKey,
  getMaxNumJob,
  createExecuter,
  RemoteJobExecuter,
  RemoteTaskExecuter,
  RemoteJobWebAPIExecuter,
  LocalTaskExecuter,
  StepjobTaskExecuter,
  _internal
};

export { numLocalJob };
