/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { EventEmitter } from "events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import { addRequest, clearAll, getRequest } from "rwatchd";
import sinon from "sinon";
import { _internal, getFirstCapture, getBulkFirstCapture, isJobFailed, getStatusCode, createRequestForWebAPI, createRequest, registerJob, cancelJobStatusCheck } from "../../../app/core/jobManager.js";
describe("#getFirstCapture", ()=>{
  beforeEach(()=>{
    //getFirstCapture is now imported directly
  });

  it("should return null if there is no match (result === null)", ()=>{
    const outputText = "No matching pattern here";
    const reCode = "value: ([0-9]+)";
    const result = getFirstCapture(outputText, reCode);
    expect(result).to.be.null;
  });

  it("should return null if a match exists but capturing group is undefined", ()=>{
    const outputText = "pattern matched but no capturing group";
    const reCode = "pattern matched";
    const result = getFirstCapture(outputText, reCode);
    expect(result).to.be.null;
  });

  it("should return the captured group if match is found and capturing group is present", ()=>{
    const outputText = "ReturnCode: 12345 found here";
    const reCode = "ReturnCode:\\s+([0-9]+)";
    const result = getFirstCapture(outputText, reCode);
    expect(result).to.equal("12345");
  });

  it("should handle empty string capture correctly (still not null if matched)", ()=>{
    const outputText = "PrefixSuffix";
    const reCode = "Prefix()Suffix";
    const result = getFirstCapture(outputText, reCode);
    expect(result).to.equal("");
  });
});

describe("#getBulkFirstCapture", ()=>{
  beforeEach(()=>{
    //getBulkFirstCapture is now imported directly
  });

  it("should return [1, []] if no lines match the pattern", ()=>{
    const outputText = [
      "some line",
      "another line",
      "yet another line"
    ].join("\n");

    const reSubCode = /CODE=(\d+)/;
    const result = getBulkFirstCapture(outputText, reSubCode);

    expect(result).to.deep.equal([1, []]);
  });

  it("should return [0, codeList] if some lines match and at least one capture is '0'", ()=>{
    const outputText = [
      "some line CODE=1",
      "some line CODE=0",
      "last line CODE=2"
    ].join("\n");

    const reSubCode = /CODE=(\d+)/;
    const result = getBulkFirstCapture(outputText, reSubCode);

    expect(result).to.deep.equal([0, ["1", "0", "2"]]);
  });

  it("should return [1, codeList] if all captures are not '0'", ()=>{
    const outputText = [
      "some line CODE=5",
      "some line CODE=9"
    ].join("\n");

    const reSubCode = /CODE=(\d+)/;
    const result = getBulkFirstCapture(outputText, reSubCode);

    expect(result).to.deep.equal([1, ["5", "9"]]);
  });

  it("should treat lines with undefined capture group as nonzero, returning [1, codeList]", ()=>{
    const outputText = [
      "line1 CODE=0",
      "line2 CODE=123"
    ].join("\n");

    const reSubCode = /CODE=\d+/;

    const result = getBulkFirstCapture(outputText, reSubCode);

    expect(result).to.deep.equal([1, [undefined, undefined]]);
  });
});

describe("#isJobFailed", ()=>{
  beforeEach(()=>{
    //isJobFailed is now imported directly
  });

  //acceptableJobStatus is the list of codes that mean "OK" (not failed). isJobFailed()
  //returns true (failed) when code is NOT in that list.
  it("should return false if acceptableJobStatus is undefined and code is '0'", ()=>{
    const JS = {};
    const code = "0";
    const result = isJobFailed(JS, code);
    expect(result).to.be.false;
  });

  it("should return true if acceptableJobStatus is undefined and code is not '0'", ()=>{
    const JS = {};
    const code = "1";
    const result = isJobFailed(JS, code);
    expect(result).to.be.true;
  });

  it("should return false if acceptableJobStatus is an array and code is included in the array", ()=>{
    const JS = {
      acceptableJobStatus: ["1", "99", "abc"]
    };
    const code = "99";
    const result = isJobFailed(JS, code);
    expect(result).to.be.false;
  });

  it("should return true if acceptableJobStatus is an array and code is not included in the array", ()=>{
    const JS = {
      acceptableJobStatus: ["1", "99", "abc"]
    };
    const code = "xyz";
    const result = isJobFailed(JS, code);
    expect(result).to.be.true;
  });

  it("should return false if acceptableJobStatus is an object that has toString() and code matches that string", ()=>{
    const JS = {
      acceptableJobStatus: {
        toString: ()=>{ return "ABC"; }
      }
    };
    const code = "ABC";
    const result = isJobFailed(JS, code);
    expect(result).to.be.false;
  });

  it("should return true if acceptableJobStatus is an object that has toString() but code does not match", ()=>{
    const JS = {
      acceptableJobStatus: {
        toString: ()=>{ return "ABC"; }
      }
    };
    const code = "DEF";
    const result = isJobFailed(JS, code);
    expect(result).to.be.true;
  });

  it("should return false if acceptableJobStatus has no valid toString() function", ()=>{
    const objNoToString = Object.create(null);
    expect(typeof objNoToString.toString).to.equal("undefined");

    const JS = {
      acceptableJobStatus: objNoToString
    };
    const code = "anything";
    const result = isJobFailed(JS, code);
    expect(result).to.be.false;
  });

  //reproduction (a canceled job was judged as a normal exit): acceptableJobStatus is a list of PC (PJM code)
  //values that are NOT a failure (per the Fugaku job scheduler's actual definition -
  //0: normal exit, 6: canceled by a stepjob dependency expression - see Technical
  //Computing Suite V4.0L20 command reference, pjstat(1) "PC"). code should therefore
  //be judged failed when it is NOT in that list. The production jobScheduler.json
  //entries (Fugaku, PBSPro) also write acceptableJobStatus as JSON numbers, while
  //code is always a string (regexp capture group) - the comparison must not depend
  //on both sides being the same type.
  describe("with a real jobScheduler.json shape (numeric acceptableJobStatus)", ()=>{
    const fugakuJS = {
      acceptableJobStatus: [0, 6] //verbatim from server/app/db/jobScheduler.json's Fugaku entry
    };

    it("should return false for PC=0 (normal exit)", ()=>{
      expect(isJobFailed(fugakuJS, "0")).to.be.false;
    });

    it("should return false for PC=6 (canceled by stepjob dependency, not a real failure)", ()=>{
      expect(isJobFailed(fugakuJS, "6")).to.be.false;
    });

    it("should return true for PC=1 (canceled via pjdel - e.g. stopProject) since 1 is not an accepted code", ()=>{
      expect(isJobFailed(fugakuJS, "1")).to.be.true;
    });
  });
  //a successful SLURM job was judged as failed: the status of a finished job of SLURM is the State of sacct (e.g. COMPLETED)
  describe("SLURM of server/app/db/jobScheduler.json", ()=>{
    const SLURM = JSON.parse(readFileSync(new URL("../../../app/db/jobScheduler.json", import.meta.url), "utf8")).SLURM;
    it("should not judge a completed job as failed", async ()=>{
      const task = { projectRootDir: "/some/project", jobID: "705862", type: "task" };
      sinon.stub(_internal, "getLogger").returns({ debug: sinon.stub(), trace: sinon.stub(), warn: sinon.stub() });

      try {
        //output of statAfter (sacct -P --delimiter=, -o JobID,State,ExitCode -n -j 705862)
        expect(await getStatusCode(SLURM, task, 0, "705862,COMPLETED,0:0\n705862.batch,COMPLETED,0:0\n")).to.equal(0);
      } finally {
        sinon.restore();
      }
      expect(task.jobStatus).to.equal("COMPLETED");
      expect(isJobFailed(SLURM, task.jobStatus)).to.be.false;
    });
    it("should judge a failed job as failed", ()=>{
      expect(isJobFailed(SLURM, "FAILED")).to.be.true;
      expect(isJobFailed(SLURM, "CANCELLED")).to.be.true;
    });
    //rwatchd asks for all jobs of one host with one command
    it("should see each of two running jobs as running", async function () {
      this.timeout(20000);
      const dir = mkdtempSync(path.join(os.tmpdir(), "wheel-sacct-"));
      //sacct takes "11,12" as two jobs and reads "11-j12" as job 11
      writeFileSync(path.join(dir, "sacct"), `for a in "$@"; do list=$a; done
for id in $(echo "$list" | tr , " "); do id=\${id%%-*}; printf '%s,RUNNING\\n%s.batch,RUNNING\\n' "$id" "$id"; done
`);

      try {
        const answers = await Promise.all(["11", "12"].map((jobID)=>{
          //without the command for finished jobs, which would go through ssh
          const { finishedHook, ...request } = createRequest({ host: "localhost", statusCheckInterval: 1 }, { type: "task", jobID }, SLURM);
          expect(finishedHook.cmd).to.match(/^sacct /);
          const id = addRequest({ ...request, cmd: request.cmd.replace("sacct", `sh ${dir}/sacct`), hostInfo: { host: "localhost" } });

          return new Promise((resolve)=>{
            for (const name of ["checked", "finished", "failed"]) {
              getRequest(id).event.once(name, ()=>{
                resolve(name);
              });
            }
          });
        }));
        expect(answers).to.deep.equal(["checked", "checked"]);
      } finally {
        await clearAll();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe("#getStatusCode", ()=>{
  //eslint-disable-next-line no-unused-vars
  let getLoggerStub;
  let loggerDebugStub;
  let loggerWarnStub;
  let getFirstCaptureStub;
  let getBulkFirstCaptureStub;
  let createBulkStatusFileStub;

  beforeEach(()=>{
    //getStatusCode is now imported directly
    loggerDebugStub = sinon.stub();
    loggerWarnStub = sinon.stub();
    getLoggerStub = sinon.stub(_internal, "getLogger").returns({ debug: loggerDebugStub, warn: loggerWarnStub });
    getFirstCaptureStub = sinon.stub(_internal, "getFirstCapture");
    getBulkFirstCaptureStub = sinon.stub(_internal, "getBulkFirstCapture");
    createBulkStatusFileStub = sinon.stub(_internal, "createBulkStatusFile").resolves();
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should return parsed int when (task.type !== 'bulkjobTask') and everything is normal", async ()=>{
    const JS = {
      reJobStatusCode: "RE_JOB_STATUSCODE_{{ JOBID }}=" + "(d+)",
      reReturnCode: "RE_RETURNCODE_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0, 1]
    };
    const task = {
      type: "normalTask",
      jobID: "123",
      projectRootDir: "/dummy/dir"
    };
    const statCmdRt = 0;
    const outputText = "RE_JOB_STATUSCODE_123=0\nRE_RETURNCODE_123=5";

    getFirstCaptureStub.onFirstCall().returns("0");
    getFirstCaptureStub.onSecondCall().returns("5");

    const result = await getStatusCode(JS, task, statCmdRt, outputText);

    expect(result).to.equal(5);
    expect(task.jobStatus).to.equal("0");
    expect(task.rt).to.equal(5);
    expect(loggerDebugStub.called).to.be.false;
    expect(loggerWarnStub.called).to.be.false;
  });

  it("should use JS.reJobStatus instead of JS.reJobStatusCode if the latter is undefined", async ()=>{
    const JS = {
      reJobStatus: "FALLBACK_{{ JOBID }}=" + "(d+)",
      reReturnCode: "FALLBACK_RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0]
    };
    const task = {
      type: "normalTask",
      jobID: "999",
      projectRootDir: "/dummy/fallback"
    };
    const statCmdRt = 0;
    const outputText = "FALLBACK_999=2\nFALLBACK_RET_999=4";

    getFirstCaptureStub.onFirstCall().returns("2");
    getFirstCaptureStub.onSecondCall().returns("4");

    const result = await getStatusCode(JS, task, statCmdRt, outputText);

    expect(result).to.equal(4);
    expect(task.jobStatus).to.equal("2");
    expect(loggerWarnStub.called).to.be.false;
  });

  it("should set jobStatus to -2 when jobStatus is not found (null)", async ()=>{
    const JS = {
      reJobStatusCode: "NO_MATCH_{{ JOBID }}=" + "(d+)",
      reReturnCode: "ANY_RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0]
    };
    const task = {
      type: "normalTask",
      jobID: "111",
      projectRootDir: "/dummy/null"
    };
    const statCmdRt = 0;
    const outputText = "SOME_OTHER_TEXT";

    getFirstCaptureStub.onFirstCall().returns(null);
    getFirstCaptureStub.onSecondCall().returns("5");

    const result = await getStatusCode(JS, task, statCmdRt, outputText);

    expect(result).to.equal(5);
    expect(task.jobStatus).to.equal(-2);
    expect(loggerWarnStub.called).to.be.true;
  });

  it("should return -2 immediately if statCmdRt is not acceptable", async ()=>{
    const JS = {
      reJobStatusCode: "ANY_{{ JOBID }}=" + "(d+)",
      reReturnCode: "ANY_RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0, 5]
    };
    const task = {
      type: "normalTask",
      jobID: "222",
      projectRootDir: "/dummy/stat"
    };
    const statCmdRt = 3;
    const outputText = "";

    const result = await getStatusCode(JS, task, statCmdRt, outputText);
    expect(result).to.equal(-2);
    expect(loggerWarnStub.calledWithMatch("status check command failed (3)")).to.be.true;
  });

  it("should return 0 if statCmdRt is acceptable but not zero", async ()=>{
    const JS = {
      reJobStatusCode: "ANY_{{ JOBID }}=" + "(d+)",
      reReturnCode: "ANY_RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0, 8]
    };
    const task = {
      type: "normalTask",
      jobID: "333",
      projectRootDir: "/dummy/stat"
    };
    const statCmdRt = 8;
    const outputText = "";

    const result = await getStatusCode(JS, task, statCmdRt, outputText);
    expect(result).to.equal(0);
    expect(loggerWarnStub.calledWithMatch("it may fail to get job script's return code. so it is overwirted by 0")).to.be.true;
  });

  it("should fall back to isJobFailed(JS, task.jobStatus) when strRt is null (no acceptableJobStatus -> defaults to '0' being OK)", async ()=>{
    const JS = {
      reJobStatusCode: "JS_{{ JOBID }}=" + "(d+)",
      reReturnCode: "RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0]
    };
    const task = {
      type: "normalTask",
      jobID: "444",
      projectRootDir: "/dummy/nullret"
    };
    const statCmdRt = 0;
    const outputText = "JS_444=0";

    getFirstCaptureStub.onFirstCall().returns("0"); //task.jobStatus = "0", which is the default "OK" code
    getFirstCaptureStub.onSecondCall().returns(null);

    const result = await getStatusCode(JS, task, statCmdRt, outputText);
    expect(result).to.equal(0);
    expect(loggerWarnStub.calledWithMatch("return code not available, falling back to job status code")).to.be.true;
  });

  //reproduction (a canceled job was judged as a normal exit): when strRt is null (script's own return code is not
  //obtainable/trustworthy - e.g. a CCL'd job on Fugaku, once reReturnCode is fixed to stop
  //matching CCL rows), design policy says fall back to the job status code (PC) via
  //isJobFailed(JS, task.jobStatus) rather than a hardcoded -2. A hardcoded -2 wrongly fails
  //jobs whose PC is actually in acceptableJobStatus (e.g. PC=6, canceled by a stepjob
  //dependency expression - not a real failure).
  describe("PC fallback when strRt is null (design policy: EC unavailable -> use PC via isJobFailed)", ()=>{
    const fugakuJS = {
      reJobStatusCode: "JS_{{ JOBID }}=" + "(d+)",
      reReturnCode: "RET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0],
      acceptableJobStatus: [0, 6] //verbatim from server/app/db/jobScheduler.json's Fugaku entry
    };

    it("should return non-zero (failed) when PC is not in acceptableJobStatus (e.g. PC=1, canceled via pjdel)", async ()=>{
      const task = { type: "normalTask", jobID: "777", projectRootDir: "/dummy/pcfallback1" };
      getFirstCaptureStub.onFirstCall().returns("1"); //task.jobStatus = "1" (PC=1)
      getFirstCaptureStub.onSecondCall().returns(null); //strRt not obtainable

      const result = await getStatusCode(fugakuJS, task, 0, "JS_777=1");
      expect(result).to.equal(1);
    });

    it("should return 0 (not failed) when PC is in acceptableJobStatus (e.g. PC=6, canceled by stepjob dependency)", async ()=>{
      const task = { type: "normalTask", jobID: "778", projectRootDir: "/dummy/pcfallback2" };
      getFirstCaptureStub.onFirstCall().returns("6"); //task.jobStatus = "6" (PC=6)
      getFirstCaptureStub.onSecondCall().returns(null); //strRt not obtainable

      const result = await getStatusCode(fugakuJS, task, 0, "JS_778=6");
      expect(result).to.equal(0);
    });
  });

  it("should handle bulkjobTask by calling createBulkStatusFile", async ()=>{
    const JS = {
      reJobStatusCode: "NO_USE",
      reSubJobStatusCode: "SUBSTATUS_{{ JOBID }}=" + "(d+)",
      reReturnCode: "NO_USE",
      reSubReturnCode: "SUBRET_{{ JOBID }}=" + "(d+)",
      acceptableRt: [0]
    };
    const task = {
      type: "bulkjobTask",
      jobID: "666",
      projectRootDir: "/dummy/bulk"
    };
    const statCmdRt = 0;
    const outputText = "SUBSTATUS_666=0\nSUBRET_666=1\nSUBSTATUS_666=0\nSUBRET_666=0";

    getBulkFirstCaptureStub.onFirstCall().returns([0, ["0", "0"]]);
    getBulkFirstCaptureStub.onSecondCall().returns([1, ["1", "0"]]);

    const result = await getStatusCode(JS, task, statCmdRt, outputText);

    expect(result).to.equal(1);
    expect(task.jobStatus).to.equal(0);
    expect(task.rt).to.equal(1);
    expect(createBulkStatusFileStub.calledOnce).to.be.true;
    expect(loggerDebugStub.calledWithMatch("JobStatus: 0 ,jobStatusList: 0,0")).to.be.true;
    expect(loggerDebugStub.calledWithMatch("rt: 1 ,rtCodeList: 1,0")).to.be.true;
  });
});

describe("#createRequestForWebAPI", ()=>{
  let createRequestForWebAPIFunc;
  let originalCertFilename;
  let originalCertPassphrase;
  let hostinfo;
  let task;
  let JS;

  beforeEach(()=>{
    createRequestForWebAPIFunc = createRequestForWebAPI;
    originalCertFilename = process.env.WHEEL_CERT_FILENAME;
    originalCertPassphrase = process.env.WHEEL_CERT_PASSPHRASE;
    process.env.WHEEL_CERT_FILENAME = "testCertFile.p12";
    process.env.WHEEL_CERT_PASSPHRASE = "testCertPass";

    hostinfo = {
      statusCheckInterval: 5
    };
    task = {
      jobID: "12345"
    };
    JS = {
      statDelimiter: "\n",
      reRunning: "RUNNING_{{ JOBID }}",
      allowEmptyOutput: false
    };
  });

  afterEach(()=>{
    process.env.WHEEL_CERT_FILENAME = originalCertFilename;
    process.env.WHEEL_CERT_PASSPHRASE = originalCertPassphrase;
    sinon.restore();
  });

  it("should return a valid request object for Fugaku webAPI", ()=>{
    const result = createRequestForWebAPIFunc(hostinfo, task, JS);
    expect(result).to.be.an("object");
    expect(result.cmd).to.be.a("string");
    expect(result.cmd).to.include("curl");
    expect(result.cmd).to.include("testCertFile.p12");
    expect(result.cmd).to.include("testCertPass");
    expect(result.withoutArgument).to.be.true;
    expect(result.finishedLocalHook).to.be.an("object");
    expect(result.finishedLocalHook.cmd).to.include("12345");
    expect(result.delimiter).to.equal("\n");
    expect(result.re).to.equal("RUNNING_12345");
    expect(result.interval).to.equal(5 * 1000);
    expect(result.argument).to.equal("12345");
    expect(result.hostInfo).to.deep.equal({ host: "localhost" });
    expect(result.numAllowFirstFewEmptyOutput).to.equal(3);
    expect(result.allowEmptyOutput).to.be.false;
  });
});

describe("#createRequest", ()=>{
  let createRequestFunc;
  let hostinfo;
  let task;
  let JS;

  beforeEach(()=>{
    createRequestFunc = createRequest;
    hostinfo = {
      statusCheckInterval: 10,
      someOtherProperty: "dummy"
    };
    task = {
      jobID: "9999"
    };
    JS = {
      stat: "qstat",
      statAfter: "qstat -f",
      bulkstat: "qstat-bulk",
      bulkstatAfter: "qstat-bulk -f",
      statDelimiter: "\n",
      reRunning: "RUNNING_{{ JOBID }}",
      allowEmptyOutput: true
    };
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should return correct object when task.type is not 'bulkjobTask'", ()=>{
    task.type = "normalTask";

    const result = createRequestFunc(hostinfo, task, JS);
    expect(result).to.be.an("object");
    expect(result.cmd).to.equal("qstat");
    expect(result.finishedHook).to.deep.equal({
      cmd: "qstat -f",
      withArgument: true
    });
    expect(result.delimiter).to.equal("\n");
    expect(result.re).to.equal("RUNNING_9999");
    expect(result.interval).to.equal(10 * 1000);
    expect(result.argument).to.equal("9999");
    expect(result.hostInfo).to.equal(hostinfo);
    expect(result.numAllowFirstFewEmptyOutput).to.equal(3);
    expect(result.allowEmptyOutput).to.be.true;
  });

  it("should return correct object when task.type is 'bulkjobTask'", ()=>{
    task.type = "bulkjobTask";

    const result = createRequestFunc(hostinfo, task, JS);
    expect(result).to.be.an("object");
    expect(result.cmd).to.equal("qstat-bulk");
    expect(result.finishedHook).to.deep.equal({
      cmd: "qstat-bulk -f",
      withArgument: true
    });
    expect(result.delimiter).to.equal("\n");
    expect(result.re).to.equal("RUNNING_9999");
    expect(result.interval).to.equal(10 * 1000);
    expect(result.argument).to.equal("9999");
    expect(result.hostInfo).to.equal(hostinfo);
    expect(result.numAllowFirstFewEmptyOutput).to.equal(3);
    expect(result.allowEmptyOutput).to.be.true;
  });

  //several Slurm jobs are watched by one sacct command. rwatchd trims the delimiter and joins the
  //job IDs with it, and builds the RegExp from reRunning without any flag.
  describe("SLURM of server/app/db/jobScheduler.json with several jobs watched at once", ()=>{
    const SLURM = JSON.parse(readFileSync(new URL("../../../app/db/jobScheduler.json", import.meta.url), "utf8")).SLURM;
    let requests;
    beforeEach(()=>{
      requests = ["101", "102", "103"].map((jobID)=>{
        return createRequestFunc(hostinfo, { jobID, type: "task" }, SLURM);
      });
    });
    it("should pass every job ID to sacct", ()=>{
      const delimiter = requests[0].delimiter.trim();
      const cmd = `${requests[0].cmd.trim()} ${requests.map((e)=>{
        return e.argument;
      }).join(delimiter)}`;
      expect(cmd).to.match(/ -j 101,102,103$/);
    });
    it("should judge a job that is not on the first line as running", ()=>{
      const output = "101,COMPLETED\n102,RUNNING\n103,PENDING";
      expect(new RegExp(requests[0].re).test(output)).to.be.false;
      expect(new RegExp(requests[1].re).test(output)).to.be.true;
      expect(new RegExp(requests[2].re).test(output)).to.be.true;
    });
  });
});

describe("#registerJob", ()=>{
  //eslint-disable-next-line no-unused-vars
  let jobSchedulerStub;
  let addRequestStub;
  let getRequestStub;
  let delRequestStub;
  //eslint-disable-next-line no-unused-vars
  let getLoggerStub;
  let createRequestForWebAPIStub;
  let createRequestStub;
  let getStatusCodeStub;
  let isJobFailedStub;
  let hostinfo;
  let task;

  beforeEach(()=>{
    //registerJob is now imported directly
    jobSchedulerStub = sinon.stub(_internal, "jobScheduler").value({
      dummyJS: {
        maxStatusCheckError: 2,
        stat: "dummyStatCommand",
        bulkstat: "dummyBulkStatCommand",
        statAfter: "dummyAfterCommand",
        bulkstatAfter: "dummyBulkAfterCommand",
        statDelimiter: "\n",
        reRunning: "RUNNING",
        allowEmptyOutput: false,
        acceptableRt: [0]
      }
    });
    addRequestStub = sinon.stub(_internal, "addRequest");
    getRequestStub = sinon.stub(_internal, "getRequest");
    delRequestStub = sinon.stub(_internal, "delRequest");
    getLoggerStub = sinon.stub(_internal, "getLogger").returns({ debug: sinon.stub(), trace: sinon.stub(), warn: sinon.stub() });
    createRequestForWebAPIStub = sinon.stub(_internal, "createRequestForWebAPI");
    createRequestStub = sinon.stub(_internal, "createRequest");
    getStatusCodeStub = sinon.stub(_internal, "getStatusCode");
    isJobFailedStub = sinon.stub(_internal, "isJobFailed");

    hostinfo = {
      jobScheduler: "dummyJS",
      useWebAPI: false,
      statusCheckInterval: 1
    };
    task = {
      projectRootDir: "/some/project",
      jobID: "12345",
      type: "normalTask"
    };
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should reject if jobScheduler setting not found", async ()=>{
    hostinfo.jobScheduler = "notFoundScheduler";

    try {
      await registerJob(hostinfo, task);
      expect.fail("Expected registerJob to throw, but it did not");
    } catch (err) {
      expect(err.message).to.equal("jobscheduler setting not found!");
      expect(err.hostinfo).to.deep.equal(hostinfo);
    }
  });

  it("should use createRequestForWebAPI if useWebAPI=true", async ()=>{
    hostinfo.useWebAPI = true;
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "localhost" },
      event: eventEmitter
    };
    createRequestForWebAPIStub.returns(requestObj);
    addRequestStub.returns("req-999");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    expect(createRequestForWebAPIStub.calledOnce).to.be.true;
    expect(createRequestStub.notCalled).to.be.true;

    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);

    eventEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "localhost" },
      finishedLocalHook: {
        rt: 0,
        output: "some dummy output"
      }
    });

    const result = await p;
    expect(result).to.equal(0);
  });

  it("should re-check output if after cmd output is empty, then continue", async ()=>{
    const firstEmitter = new EventEmitter();
    const firstRequestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: firstEmitter
    };
    createRequestStub.returns(firstRequestObj);

    let addRequestCallCount = 0;
    addRequestStub.callsFake(()=>{
      if (addRequestCallCount === 0) {
        addRequestCallCount++;
        return "req-987";
      } else if (addRequestCallCount === 1) {
        addRequestCallCount++;
        return "req-recheck";
      } else {
        addRequestCallCount++;
        return "req-other";
      }
    });

    const secondEmitter = new EventEmitter();
    const secondRequestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: secondEmitter
    };
    getRequestStub.callsFake((id)=>{
      if (id === "req-987") {
        return firstRequestObj;
      } else if (id === "req-recheck") {
        return secondRequestObj;
      }
      return undefined;
    });

    const p = registerJob(hostinfo, task);

    firstEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      finishedHook: { rt: 0, output: "" }
    });

    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);

    secondEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      finishedHook: { rt: 0, output: "recheck success" }
    });

    const result = await p;
    expect(result).to.equal(0);
    expect(addRequestStub.callCount).to.equal(2);
  });

  //the request passed with "finished" is rwatchd's internal request, which has an
  //EventEmitter with listeners (functions), so structuredClone() of it threw DataCloneError
  it("should re-check with a new request when the finished request is rwatchd's internal one", async ()=>{
    const firstEmitter = new EventEmitter();
    createRequestStub.returns({ argument: "12345", hostInfo: { host: "dummyHost" } });
    const secondEmitter = new EventEmitter();
    addRequestStub.onFirstCall().returns("req-first");
    addRequestStub.onSecondCall().returns("req-recheck");
    getRequestStub.withArgs("req-first").returns({ event: firstEmitter });
    getRequestStub.withArgs("req-recheck").returns({ event: secondEmitter, rt: 0, lastOutput: "recheck success" });
    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);

    const p = registerJob(hostinfo, task);

    //the shape of the request which rwatchd emits
    const internalEvent = new EventEmitter();
    internalEvent.once("done", ()=>{});
    const hostInfo = { host: "dummyHost", password: ()=>{
      return "dummy";
    } };
    firstEmitter.emit("finished", {
      id: "req-first",
      argument: "12345",
      checkCount: 3,
      event: internalEvent,
      re: /RUNNING/,
      cmd: "dummyStatCommand",
      delimiter: "\n",
      interval: 1000,
      hostInfo,
      finishedHook: { cmd: "dummyAfterCommand", withArgument: true, rt: 0, output: "" }
    });
    //let the "finished" listener add the re-check request
    await new Promise((resolve)=>{
      setImmediate(resolve);
    });
    secondEmitter.emit("finished");

    const result = await p;
    expect(result).to.equal(0);
    expect(addRequestStub.callCount).to.equal(2);
    const request2 = addRequestStub.secondCall.args[0];
    expect(request2).to.include({ cmd: "dummyAfterCommand", argument: "12345", delimiter: "\n", interval: 1000 });
    expect(request2.hostInfo).to.equal(hostInfo);
    expect(request2).to.not.have.any.keys("id", "event", "finishedHook", "finishedLocalHook", "checkCount");
  });

  it("should use createRequest if useWebAPI=false", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-123");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    expect(createRequestForWebAPIStub.notCalled).to.be.true;
    expect(createRequestStub.calledOnce).to.be.true;

    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);

    eventEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      finishedHook: {
        rt: 0,
        output: "some normal output"
      }
    });

    const result = await p;
    expect(result).to.equal(0);
  });

  it("should increment error count on 'checked' if request.rt != 0 and reject when it exceeds max", async ()=>{
    hostinfo.maxStatusCheckError = 2;
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-abc");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    eventEmitter.emit("checked", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      rt: 999,
      checkCount: 1,
      lastOutput: "some output"
    });
    eventEmitter.emit("checked", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      rt: 999,
      checkCount: 2,
      lastOutput: "some output"
    });

    try {
      eventEmitter.emit("checked", {
        argument: "12345",
        hostInfo: { host: "dummyHost" },
        rt: 999,
        checkCount: 3,
        lastOutput: "some output"
      });
      await p;
      expect.fail("Expected to reject, but resolved");
    } catch (err) {
      expect(err.message).to.equal("max status check error exceeded");
      expect(delRequestStub.calledOnceWithExactly("req-abc")).to.be.true;
    }
  });

  //the limit is the setting of the remote host (max number of status check
  //error allowed), which jobScheduler.json does not have
  it("should use maxStatusCheckError of the remote host setting", async ()=>{
    delete _internal.jobScheduler.dummyJS.maxStatusCheckError;
    hostinfo.maxStatusCheckError = 1;
    const eventEmitter = new EventEmitter();
    const requestObj = { argument: "12345", hostInfo: { host: "dummyHost" }, event: eventEmitter };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-host");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);
    for (const checkCount of [1, 2]) {
      eventEmitter.emit("checked", { argument: "12345", hostInfo: { host: "dummyHost" }, rt: 999, checkCount, lastOutput: "some output" });
    }
    let err;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    expect(err?.message).to.equal("max status check error exceeded");
  });

  it("should reject if isJobFailed returns true", async ()=>{
    task.jobStatus = -999;

    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-555");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    getStatusCodeStub.resolves(123);
    isJobFailedStub.returns(true);

    eventEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      finishedHook: {
        rt: 0,
        output: "some output"
      }
    });

    try {
      await p;
      expect.fail("Expected to reject, but it resolved");
    } catch (err) {
      expect(err).to.equal(task.jobStatus);
    }
  });

  it("should resolve if isJobFailed is false", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-666");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);

    eventEmitter.emit("finished", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      finishedHook: {
        rt: 0,
        output: "normal output"
      }
    });

    const result = await p;
    expect(result).to.equal(0);
  });

  it("should reject on 'failed' event", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-failTest");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    const hookErr = new Error("some hook error");
    eventEmitter.emit("failed", {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      rt: 1,
      lastOutput: "failed..."
    }, hookErr);

    try {
      await p;
      expect.fail("Expected to reject, but resolved");
    } catch (err) {
      expect(err.message).to.equal("fatal error occurred during job status check");
      expect(err.request.argument).to.equal("12345");
      expect(err.hookErr).to.equal(hookErr);
    }
  });

  //the task must become unknown, not failed, when the status of the job could not be checked:
  //executerManager.js and holdingJobs.js make it unknown only when the error has jobStatusCheckFaild
  describe("errors of the job status check (the task became failed instead of unknown)", ()=>{
    let eventEmitter;
    beforeEach(()=>{
      eventEmitter = new EventEmitter();
      const requestObj = { argument: "12345", hostInfo: { host: "dummyHost" }, event: eventEmitter };
      createRequestStub.returns(requestObj);
      addRequestStub.returns("req-statusCheck");
      getRequestStub.returns(requestObj);
    });
    it("should reject with jobStatusCheckFaild when the status check errors exceed the limit", async ()=>{
      hostinfo.maxStatusCheckError = 1;
      const p = registerJob(hostinfo, task);
      for (const checkCount of [1, 2]) {
        eventEmitter.emit("checked", { argument: "12345", hostInfo: { host: "dummyHost" }, rt: 999, checkCount, lastOutput: "some output" });
      }
      const err = await p.then(()=>{
        return null;
      }, (e)=>{
        return e;
      });
      expect(err?.message).to.equal("max status check error exceeded");
      expect(err.jobStatusCheckFaild).to.be.true;
    });
    it("should reject with jobStatusCheckFaild on 'failed' event", async ()=>{
      const p = registerJob(hostinfo, task);
      eventEmitter.emit("failed", { argument: "12345", hostInfo: { host: "dummyHost" }, rt: 1, lastOutput: "failed..." });
      const err = await p.then(()=>{
        return null;
      }, (e)=>{
        return e;
      });
      expect(err?.message).to.equal("fatal error occurred during job status check");
      expect(err.jobStatusCheckFaild).to.be.true;
    });
  });

  //reproduction: stopProject cancels the job (e.g. via pjdel) but has
  //no way to also stop registerJob()'s background status polling, so a stale poll can still
  //resolve/reject long after the project has been torn down.
  it("should stash jobManagerRequestId and a jobManagerCancel closure on the task", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-cancel-1");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);

    expect(task.jobManagerRequestId).to.equal("req-cancel-1");
    expect(task.jobManagerCancel).to.be.a("function");

    //settle the promise so it doesn't dangle past the test
    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);
    eventEmitter.emit("finished", { argument: "12345", hostInfo: { host: "dummyHost" }, finishedHook: { rt: 0, output: "x" } });
    await p;
  });

  it("should delRequest and resolve with null when jobManagerCancel() is invoked (deliberate cancel, e.g. after a successful pjdel)", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-cancel-2");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);
    task.jobManagerCancel();

    const result = await p;
    expect(result).to.be.null;
    sinon.assert.calledOnceWithExactly(delRequestStub, "req-cancel-2");
  });

  it("cancelJobStatusCheck() should invoke jobManagerCancel and clear it (so a later call is a no-op)", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-cancel-3");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);
    cancelJobStatusCheck(task);

    const result = await p;
    expect(result).to.be.null;
    sinon.assert.calledOnceWithExactly(delRequestStub, "req-cancel-3");
    expect(task.jobManagerCancel).to.be.undefined;
    expect(task.jobManagerRequestId).to.be.undefined;

    //calling it again after settlement must be a no-op (no double delRequest/resolve)
    cancelJobStatusCheck(task);
    sinon.assert.calledOnce(delRequestStub);
  });

  it("should clear jobManagerCancel/jobManagerRequestId once the request settles naturally", async ()=>{
    const eventEmitter = new EventEmitter();
    const requestObj = {
      argument: "12345",
      hostInfo: { host: "dummyHost" },
      event: eventEmitter
    };
    createRequestStub.returns(requestObj);
    addRequestStub.returns("req-cancel-4");
    getRequestStub.returns(requestObj);

    const p = registerJob(hostinfo, task);
    getStatusCodeStub.resolves(0);
    isJobFailedStub.returns(false);
    eventEmitter.emit("finished", { argument: "12345", hostInfo: { host: "dummyHost" }, finishedHook: { rt: 0, output: "x" } });
    await p;

    expect(task.jobManagerCancel).to.be.undefined;
    expect(task.jobManagerRequestId).to.be.undefined;
  });
});
