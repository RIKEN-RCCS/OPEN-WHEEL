/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { addRequest, getRequest, delRequest } from "rwatchd";
import { getLogger } from "../logSettings.js";
import { jobScheduler } from "../db/db.js";
import { createBulkStatusFile } from "./execUtils.js";

const _internal = {
  addRequest,
  getRequest,
  delRequest,
  getLogger,
  jobScheduler,
  createBulkStatusFile,
  createRequest,
  createRequestForWebAPI,
  getStatusCode,
  isJobFailed,
  getFirstCapture,
  getBulkFirstCapture
};

/**
 * parse output text from batch server and get return code or jobstatus code from it
 * @param {string} outputText - output from batch server
 * @param {RegExp} reCode - regexp to extract value from outputText
 */
export function getFirstCapture(outputText, reCode) {
  const re = new RegExp(reCode, "m");
  const result = re.exec(outputText);
  const rt = result === null || typeof (result[1]) === "undefined" ? null : result[1];
  return rt;
}
_internal.getFirstCapture = getFirstCapture;

/**
 * parse output text from batch server and get bulkjob's status code from it
 * @param {string} outputText - output from batch server
 * @param {RegExp} reSubCode - regexp to extract value from outputText
 */
export function getBulkFirstCapture(outputText, reSubCode) {
  const outputs = outputText.split("\n");
  const codeRegex = new RegExp(reSubCode, "m");
  const subJobOutputs = outputs.filter((text)=>{
    return codeRegex.test(text);
  }).map((text)=>{
    return codeRegex.exec(text);
  });
  const bulkjobFailed = subJobOutputs.every((arrText)=>{
    return arrText[1] !== "0";
  });
  const result = bulkjobFailed ? 1 : 0;
  const codeList = subJobOutputs.map((arrText)=>{
    return arrText[1];
  });

  return [result, codeList];
}
_internal.getBulkFirstCapture = getBulkFirstCapture;

/**
 * check if Job status code means failed or not
 * @param {object} JS - jobScheduler.json info
 * @param {string} code - job status code get from status check command
 * @returns {boolean} - true means job is failed.
 */
export function isJobFailed(JS, code) {
  const statusList = [];
  if (typeof JS.acceptableJobStatus === "undefined") {
    statusList.push("0", 0);
  } else if (Array.isArray(JS.acceptableJobStatus)) {
    statusList.push(...JS.acceptableJobStatus);
  } else if (typeof JS.acceptableJobStatus.toString === "function") {
    statusList.push(JS.acceptableJobStatus.toString());
  } else {
    return false;
  }
  //acceptableJobStatus is a list of codes that mean "OK" - failed means NOT in that list.
  //acceptableJobStatus in jobScheduler.json is written as JSON numbers while code is always
  //a string (regexp capture group), so compare as strings on both sides.
  return !statusList.map(String).includes(String(code));
}
_internal.isJobFailed = isJobFailed;

/**
 * get status code from job status command's output
 * @param {object} JS - jobScheduler.json info
 * @param {object} task - task component instance
 * @param {number} statCmdRt  - status check command's return code
 * @param {string} outputText - output from status check command
 * @returns {number} - return code of job
 */
export async function getStatusCode(JS, task, statCmdRt, outputText) {
  //for backward compatibility use reJobStatus if JS does not have reJobStatusCode
  const reJobStatusCode = JS.reJobStatusCode || JS.reJobStatus;
  let [jobStatus, jobStatusList] = [0, []];
  if (task.type !== "bulkjobTask") {
    task.jobStatus = _internal.getFirstCapture(outputText, reJobStatusCode.replace("{{ JOBID }}", task.jobID));
  } else {
    [jobStatus, jobStatusList] = _internal.getBulkFirstCapture(outputText, JS.reSubJobStatusCode.replace("{{ JOBID }}", task.jobID));
    _internal.getLogger(task.projectRootDir).debug(`JobStatus: ${jobStatus} ,jobStatusList: ${jobStatusList}`);
    task.jobStatus = jobStatus;
  }
  if (task.jobStatus === null) {
    _internal.getLogger(task.projectRootDir).warn("get job status code failed, code is overwrited by -2");
    task.jobStatus = -2;
  }
  if (statCmdRt !== 0) {
    if (!JS.acceptableRt.includes(statCmdRt)) {
      _internal.getLogger(task.projectRootDir).warn(`status check command failed (${statCmdRt})`);
      return -2;
    }
    _internal.getLogger(task.projectRootDir).warn(`status check command returns ${statCmdRt} and it is in acceptableRt: ${JS.acceptableRt}`);
    _internal.getLogger(task.projectRootDir).warn("it may fail to get job script's return code. so it is overwirted by 0");
    return 0;
  }

  let strRt = 0;
  let [rt, rtCodeList] = [0, []];
  if (task.type !== "bulkjobTask") {
    strRt = _internal.getFirstCapture(outputText, JS.reReturnCode.replace("{{ JOBID }}", task.jobID));
  } else {
    [rt, rtCodeList] = _internal.getBulkFirstCapture(outputText, JS.reSubReturnCode.replace("{{ JOBID }}", task.jobID));
    _internal.getLogger(task.projectRootDir).debug(`rt: ${rt} ,rtCodeList: ${rtCodeList}`);
    strRt = rt;
  }
  if (strRt === null) {
    //script's own return code is not obtainable/trustworthy (job was canceled, held,
    //rejected, etc. before/without producing a real exit code). Design policy: fall back
    //to the job status code via isJobFailed() - NOT the raw status code value itself,
    //because acceptableJobStatus can list more than one "OK" code (Fugaku: [0, 6], where
    //6 means "canceled by a stepjob dependency expression" - itself not a failure), so the
    //raw code isn't safe to compare against the universal "rt === 0 means success" rule
    //downstream (executerManager.js's `state = task.rt === 0 ? "finished" : "failed"`).
    _internal.getLogger(task.projectRootDir).warn(`return code not available, falling back to job status code (${task.jobStatus})`);
    task.rt = _internal.isJobFailed(JS, task.jobStatus) ? 1 : 0;
    return task.rt;
  }
  if (task.type === "bulkjobTask") {
    //the lists are in the order of the sub jobs, but the first bulk number is not always 0
    const [rtByNumber, jobStatusByNumber] = [rtCodeList, jobStatusList].map((list)=>{
      return Object.fromEntries(list.map((code, i)=>{
        return [Number(task.startBulkNumber) + i, code];
      }));
    });
    await _internal.createBulkStatusFile(task, rtByNumber, jobStatusByNumber);
  }
  task.rt = parseInt(strRt, 10);
  return task.rt;
}
_internal.getStatusCode = getStatusCode;

/**
 * create request object to check job status by webAPI on fugaku
 * @param {object} hostinfo - target host information object
 * @param {object} task - task component instance
 * @param {object} JS - jobScheduler.json info
 */
export function createRequestForWebAPI(hostinfo, task, JS) {
  const baseURL = "https://api.fugaku.r-ccs.riken.jp/queue/computer";
  //TODO curlのオプションをaccessTokenを使うものに変更
  return {
    cmd: `curl --cert-type P12 -X POST  --cert ${process.env.WHEEL_CERT_FILENAME}:${process.env.WHEEL_CERT_PASSPHRASE} ${baseURL}/`,
    withoutArgument: true,
    finishedLocalHook: {
      cmd: `curl --cert-type P12 -X POST --cert ${process.env.WHEEL_CERT_FILENAME}:${process.env.WHEEL_CERT_PASSPHRASE} ${baseURL}/${task.jobID}`
    },
    delimiter: JS.statDelimiter,
    re: JS.reRunning.replace("{{ JOBID }}", task.jobID),
    interval: hostinfo.statusCheckInterval * 1000,
    argument: task.jobID,
    hostInfo: { host: "localhost" },
    numAllowFirstFewEmptyOutput: 3,
    allowEmptyOutput: JS.allowEmptyOutput
  };
}
_internal.createRequestForWebAPI = createRequestForWebAPI;

/**
 * create request object to check job status
 * @param {object} hostinfo - target host information object
 * @param {object} task - task component instance
 * @param {object} JS - jobScheduler.json info
 */
export function createRequest(hostinfo, task, JS) {
  return {
    cmd: task.type !== "bulkjobTask" ? JS.stat : JS.bulkstat,
    finishedHook: {
      cmd: task.type !== "bulkjobTask" ? JS.statAfter : JS.bulkstatAfter,
      withArgument: true
    },
    delimiter: JS.statDelimiter,
    re: JS.reRunning.replace("{{ JOBID }}", task.jobID),
    interval: hostinfo.statusCheckInterval * 1000,
    argument: task.jobID,
    hostInfo: hostinfo,
    numAllowFirstFewEmptyOutput: 3,
    allowEmptyOutput: JS.allowEmptyOutput
  };
}
_internal.createRequest = createRequest;

/**
 * register job to job manager
 * @param {object} hostinfo - target host information object
 * @param {object} task - task component instance
 */
export function registerJob(hostinfo, task) {
  return new Promise((resolve, reject)=>{
    const JS = _internal.jobScheduler[hostinfo.jobScheduler];
    if (!JS) {
      const err = new Error("jobscheduler setting not found!");
      err.hostinfo = hostinfo;
      reject(err);
    }
    const request = hostinfo.useWebAPI ? _internal.createRequestForWebAPI(hostinfo, task, JS) : _internal.createRequest(hostinfo, task, JS);
    const id = _internal.addRequest(request);
    task.jobManagerRequestId = id;
    task.jobManagerCancel = ()=>{
      _internal.delRequest(id);
      //deliberate cancel (e.g. stopProject already confirmed the job itself is canceled via
      //pjdel): resolve, not reject, with null so the SBS wrapper's
      //"task.state === 'not-started'" guard (executerManager.js) discards it, the same way a
      //killed local task's resolved (not rejected) exit is discarded.
      resolve(null);
    };
    const result = _internal.getRequest(id);
    const requestName = `${request.argument} on ${request.hostInfo.host}`;
    let statusCheckErrorCount = 0;
    //"max number of status check error allowed" of the remote host setting (the default of remotehostJsonSchema)
    const maxStatusCheckError = Number.isFinite(hostinfo.maxStatusCheckError) ? hostinfo.maxStatusCheckError : 10;
    result.event.on("checked", (request)=>{
      _internal.getLogger(task.projectRootDir).debug(`${requestName} status checked ${request.checkCount}`);
      _internal.getLogger(task.projectRootDir).trace(`${requestName} status checked output:\n ${request.lastOutput}`);
      //TODO accessTokenの更新が必要ならここに入れる
      if (request.rt !== 0) {
        statusCheckErrorCount++;
      }
      if (maxStatusCheckError < statusCheckErrorCount) {
        const err = new Error("max status check error exceeded");
        //the task becomes unknown, not failed (see the executer in executerManager.js and holdingJobs.js)
        err.jobStatusCheckFaild = true;
        err.numStatusCheckError = statusCheckErrorCount;
        err.maxStatusCheckError = maxStatusCheckError;
        _internal.delRequest(id);
        delete task.jobManagerCancel;
        delete task.jobManagerRequestId;
        reject(err);
      }
    });
    result.event.on("finished", async (request)=>{
      const hook = hostinfo.useWebAPI ? request.finishedLocalHook : request.finishedHook;
      _internal.getLogger(task.projectRootDir).debug(`${requestName} done`);
      _internal.getLogger(task.projectRootDir).trace(`${requestName} after cmd output:\n ${hook.output}`);
      const reEmpty = /^\s*$/;
      if (reEmpty.test(hook.output)) {
        _internal.getLogger(task.projectRootDir).trace(`${requestName} after cmd output is empty retring`);

        //the request passed here is rwatchd's internal one (it has id, an EventEmitter and so on),
        //so a new request is made from the properties of the original instead of cloning it.
        //hostInfo is passed as it is because it can have functions (password, passphrase)
        const request2 = { cmd: hook.cmd, re: reEmpty.toString() };
        for (const key of ["argument", "delimiter", "interval", "withoutArgument", "allowEmptyOutput", "numAllowFirstFewEmptyOutput", "hostInfo"]) {
          if (typeof request[key] !== "undefined") {
            request2[key] = request[key];
          }
        }

        const id2 = _internal.addRequest(request2);
        const result2 = _internal.getRequest(id2);
        await new Promise((resolve, reject)=>{
          result2.event.on("finished", ()=>{
            hook.rt = result2.rt;
            hook.output = result2.lastOutput;
            resolve();
          });
          result2.event.on("failed", (args)=>{
            reject(args);
          });
        });
      }
      const rt = await _internal.getStatusCode(JS, task, hook.rt, hook.output);
      delete task.jobManagerCancel;
      delete task.jobManagerRequestId;
      if (_internal.isJobFailed(JS, task.jobStatus)) {
        return reject(task.jobStatus);
      }
      return resolve(rt);
    });
    //faild event does not mean job failure
    result.event.on("failed", (request, hookErr)=>{
      const err = new Error("fatal error occurred during job status check");
      //the task becomes unknown, not failed (see the executer in executerManager.js and holdingJobs.js)
      err.jobStatusCheckFaild = true;
      err.request = request;
      if (typeof hookErr !== "undefined") {
        err.hookErr = hookErr;
      }
      delete task.jobManagerCancel;
      delete task.jobManagerRequestId;
      reject(err);
    });
  });
}

/**
 * stop watching a job's status that registerJob() started polling for
 * (e.g. after stopProject has confirmed the job itself is canceled; the polling went on before)
 * @param {object} task - task component instance, as passed to registerJob()
 */
export function cancelJobStatusCheck(task) {
  if (typeof task.jobManagerCancel === "function") {
    task.jobManagerCancel();
    delete task.jobManagerCancel;
    delete task.jobManagerRequestId;
  }
}
_internal.cancelJobStatusCheck = cancelJobStatusCheck;

export { _internal };
