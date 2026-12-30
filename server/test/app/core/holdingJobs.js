/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//holding state: a project whose jobs were being monitored when the server stopped goes into
//"holding" at the next start, the monitoring is resumed when the workflow screen is opened, and the
//project leaves "holding" when all the jobs are settled. only cleanProject is accepted while holding.
import path from "path";
import fs from "fs-extra";
import { EventEmitter } from "events";

//setup test framework
import * as chai from "chai";
import sinonChai from "sinon-chai";
const expect = chai.expect;
chai.use(sinonChai);
import sinon from "sinon";

//helper functions
import { projectJsonFilename, componentJsonFilename, jobManagerJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { eventEmitters } from "../../../app/core/global.js";
import { _internal as sshManagerInternal } from "../../../app/core/sshManager.js";
import { _internal as jobManagerInternal } from "../../../app/core/jobManager.js";
import { RemoteJobExecuter } from "../../../app/core/executerManager.js";
import { cancelJobStatusCheck } from "../../../app/core/jobManager.js";
import allowedOperations from "../../../../common/allowedOperations.js";

//testee
//core/holdingJobs.js is loaded in the tests which use it, so that the other tests run without it
let resumeHoldingJobs;
let _internal;
const loadHoldingJobs = async ()=>{
  ({ resumeHoldingJobs, _internal } = await import("../../../app/core/holdingJobs.js"));
};
import { cleanProject } from "../../../app/core/projectController.js";
import { reconcileProjectStates, _internal as reconcileInternal } from "../../../app/core/startupReconciliation.js";

const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");
const hostinfo = { id: "hostA", name: "hostA", host: "dummy.example.com", jobScheduler: "PBSPro", statusCheckInterval: 1, maxStatusCheckError: 10 };
const jmFilename = path.resolve(projectRootDir, `${hostinfo.id}.${jobManagerJsonFilename}`);

const readProjectState = async ()=>{
  return (await fs.readJson(path.resolve(projectRootDir, projectJsonFilename))).state;
};
const readTaskState = async (task)=>{
  return (await fs.readJson(path.resolve(task.workingDir, componentJsonFilename))).state;
};
const setProjectStateOnDisk = async (state)=>{
  const filename = path.resolve(projectRootDir, projectJsonFilename);
  const projectJson = await fs.readJson(filename);
  projectJson.state = state;
  await fs.writeJson(filename, projectJson, { spaces: 4 });
};

/**
 * make a task which is running on hostA as the dispatcher and the executer do
 * @param {string} jobID - job ID
 * @param {string} parentDir - directory of the parent component
 * @returns {object} - task component instance
 */
const makeRunningTask = async (jobID, parentDir = projectRootDir)=>{
  const task = await createNewComponent(projectRootDir, parentDir, "task", { x: 10, y: 10 });
  task.host = hostinfo.name;
  task.useJobScheduler = true;
  task.script = "run.sh";
  task.projectRootDir = projectRootDir;
  task.workingDir = path.resolve(parentDir, task.name);
  task.projectStartTime = "20261213-000000";
  task.remotehostID = hostinfo.id;
  task.remoteWorkingDir = `/remote/wheel/${task.name}`;
  task.remoteRootWorkingDir = "/remote/wheel";
  task.jobID = jobID;
  task.state = "running";
  await fs.writeJson(path.resolve(task.workingDir, componentJsonFilename), task, { spaces: 4 });
  return task;
};

describe("holding state", function () {
  this.timeout(10000);
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    eventEmitters.set(projectRootDir, { emit: sinon.stub() });
  });
  afterEach(async ()=>{
    sinon.restore();
    sshManagerInternal.db.delete(projectRootDir);
    eventEmitters.delete(projectRootDir);
  });

  describe("recording the jobs being monitored", ()=>{
    let statusCheck;
    let task;
    beforeEach(async ()=>{
      task = await makeRunningTask(null);
      task.state = "waiting";
      //submit command on hostA answers a PBSPro job ID
      const ssh = { exec: sinon.stub().callsFake(async (cmd, timeout, cb)=>{
        cb("1234.server\n");
        return 0;
      }) };
      sshManagerInternal.addSsh(projectRootDir, hostinfo, ssh);
      statusCheck = new EventEmitter();
      sinon.stub(jobManagerInternal, "addRequest").returns("req-1");
      sinon.stub(jobManagerInternal, "getRequest").returns({ event: statusCheck });
      sinon.stub(jobManagerInternal, "delRequest");
      sinon.stub(jobManagerInternal, "getStatusCode").resolves(0);
      sinon.stub(jobManagerInternal, "isJobFailed").returns(false);
    });
    const waitForJobID = async ()=>{
      for (let i = 0; i < 100 && !task.jobID; i++) {
        await new Promise((r)=>{
          setTimeout(r, 10);
        });
      }
      //wait for the file to be written after the job ID was confirmed
      await new Promise((r)=>{
        setTimeout(r, 100);
      });
    };
    it("writes the job to <remotehostID>.jm.wheel.json after its job ID is confirmed", async ()=>{
      const executer = new RemoteJobExecuter(hostinfo, true);
      const p = executer.exec(task);
      await waitForJobID();
      expect(task.jobID).to.equal("1234");
      expect(await fs.pathExists(jmFilename)).to.be.true;
      const jobs = await fs.readJson(jmFilename);
      expect(jobs).to.have.lengthOf(1);
      expect(jobs[0]).to.include({ ID: task.ID, jobID: "1234", remotehostID: hostinfo.id, workingDir: task.workingDir, remoteWorkingDir: task.remoteWorkingDir });
      statusCheck.emit("finished", { finishedHook: { rt: 0, output: "Exit_status = 0" } });
      await p;
    });
    it("removes the job from the file when the job is finished", async ()=>{
      const executer = new RemoteJobExecuter(hostinfo, true);
      const p = executer.exec(task);
      await waitForJobID();
      statusCheck.emit("finished", { finishedHook: { rt: 0, output: "Exit_status = 0" } });
      await p;
      expect(await fs.pathExists(jmFilename)).to.be.false;
    });
    it("removes the job from the file when the status check is canceled (stopProject)", async ()=>{
      const executer = new RemoteJobExecuter(hostinfo, true);
      const p = executer.exec(task);
      await waitForJobID();
      cancelJobStatusCheck(task);
      await p;
      expect(await fs.pathExists(jmFilename)).to.be.false;
    });
  });

  describe("entering holding at the server start", ()=>{
    it("waits until holding is written", async ()=>{
      let written = false;
      sinon.stub(reconcileInternal, "checkRunningJobs").resolves({ jmFiles: ["hostA.jm.wheel.json"] });
      sinon.stub(reconcileInternal, "setProjectState").callsFake(async ()=>{
        await new Promise((r)=>{
          setTimeout(r, 50);
        });
        written = true;
      });
      await reconcileProjectStates({ getAll: ()=>{
        return [{ path: projectRootDir }];
      } });
      expect(written).to.be.true;
    });
  });

  describe("resuming the monitoring when the workflow screen is opened", ()=>{
    let task0;
    let task1;
    let registerJob;
    let createSsh;
    let stageOut;
    beforeEach(async ()=>{
      await loadHoldingJobs();
      task0 = await makeRunningTask("100");
      task1 = await makeRunningTask("101");
      await fs.writeJson(jmFilename, [task0, task1]);
      await setProjectStateOnDisk("holding");
      sinon.stub(_internal, "remoteHost").value({ get: (id)=>{
        return id === hostinfo.id ? hostinfo : undefined;
      } });
      createSsh = sinon.stub(_internal, "createSsh").resolves();
      sinon.stub(_internal, "removeSsh");
      registerJob = sinon.stub(_internal, "registerJob").resolves(0);
      stageOut = sinon.stub(_internal, "stageOut").resolves();
    });
    it("does nothing if the project is not holding", async ()=>{
      await setProjectStateOnDisk("stopped");
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(registerJob.called).to.be.false;
      expect(await fs.pathExists(jmFilename)).to.be.true;
    });
    it("connects to the remote host with the client which opened the workflow screen", async ()=>{
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(createSsh.calledOnce).to.be.true;
      expect(createSsh.firstCall.args.slice(0, 4)).to.deep.equal([projectRootDir, hostinfo.name, hostinfo, "client-1"]);
    });
    it("keeps holding and tells the person while the signer page is not connected", async ()=>{
      const page = sinon.stub(_internal, "agentRelayPageToOpen").returns("/signer/");
      const notifyUser = sinon.stub(_internal, "notifyUser");
      expect(await resumeHoldingJobs(projectRootDir, "client-1")).to.be.null;
      expect(page.firstCall.args).to.deep.equal(["client-1"]);
      expect(notifyUser.firstCall.args[1]).to.include("/signer/").and.include("2 件");
      expect(createSsh.called).to.be.false;
      expect(await readProjectState()).to.equal("holding");
      expect(await fs.pathExists(jmFilename)).to.be.true;
      page.returns(null); //the page is open now, and the screen is opened again
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readProjectState()).to.equal("finished");
    });
    it("resumes the monitoring of every job in the file", async ()=>{
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(registerJob.callCount).to.equal(2);
      expect(registerJob.getCalls().map((c)=>{
        return c.args[1].jobID;
      })).to.have.members(["100", "101"]);
      expect(registerJob.firstCall.args[0]).to.equal(hostinfo);
    });
    it("does not resume twice while it is resuming", async ()=>{
      await Promise.all([
        resumeHoldingJobs(projectRootDir, "client-1"),
        resumeHoldingJobs(projectRootDir, "client-2")
      ]);
      expect(registerJob.callCount).to.equal(2);
    });
    it("finished jobs: the tasks are finished, the files are got back and the project is finished", async ()=>{
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("finished");
      expect(await readTaskState(task1)).to.equal("finished");
      expect(stageOut.callCount).to.equal(2);
      expect(await fs.pathExists(jmFilename)).to.be.false;
      expect(await readProjectState()).to.equal("finished");
    });
    it("a job with non-zero return code: the task and the project are failed", async ()=>{
      registerJob.callsFake(async (h, task)=>{
        return task.jobID === "100" ? 1 : 0;
      });
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("failed");
      expect(await readTaskState(task1)).to.equal("finished");
      expect(await readProjectState()).to.equal("failed");
    });
    it("a job judged as failed by the job scheduler: the task and the project are failed", async ()=>{
      registerJob.callsFake(async (h, task)=>{
        if (task.jobID === "100") {
          throw "F";
        }
        return 0;
      });
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("failed");
      expect(await readProjectState()).to.equal("failed");
    });
    it("unknown is prior to failed", async ()=>{
      registerJob.callsFake(async (h, task)=>{
        if (task.jobID === "100") {
          const err = new Error("max status check error exceeded");
          err.jobStatusCheckFaild = true;
          throw err;
        }
        return 1;
      });
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("unknown");
      expect(await readTaskState(task1)).to.equal("failed");
      expect(await readProjectState()).to.equal("unknown");
    });
    it("a job on a remote host which is no longer defined: the task and the project are unknown", async ()=>{
      sinon.stub(_internal, "remoteHost").value({ get: ()=>{
        return undefined;
      } });
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(registerJob.called).to.be.false;
      expect(await readTaskState(task0)).to.equal("unknown");
      expect(await fs.pathExists(jmFilename)).to.be.false;
      expect(await readProjectState()).to.equal("unknown");
    });
    it("a task whose files could not be got back stays stage-out and the project is stopped (stage-out is not finished)", async ()=>{
      stageOut.callsFake(async (task)=>{
        task.state = "stage-out";
        await fs.writeJson(path.resolve(task.workingDir, componentJsonFilename), task, { spaces: 4 });
        throw new Error("rsync failed");
      });
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("stage-out");
      expect(await readProjectState()).to.equal("stopped");
    });
  });

  describe("the project state after holding when all the jobs are finished", ()=>{
    let wf0;
    beforeEach(async ()=>{
      await loadHoldingJobs();
      sinon.stub(_internal, "remoteHost").value({ get: ()=>{
        return hostinfo;
      } });
      sinon.stub(_internal, "createSsh").resolves();
      sinon.stub(_internal, "removeSsh");
      sinon.stub(_internal, "registerJob").resolves(0);
      sinon.stub(_internal, "stageOut").resolves();
      wf0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      wf0.state = "running";
      await fs.writeJson(path.resolve(projectRootDir, wf0.name, componentJsonFilename), wf0, { spaces: 4 });
      await setProjectStateOnDisk("holding");
    });
    const readState = async (...dirs)=>{
      return (await fs.readJson(path.resolve(projectRootDir, ...dirs, componentJsonFilename))).state;
    };
    it("all the components are finished: the project and the workflows are finished", async ()=>{
      const task0 = await makeRunningTask("100", path.resolve(projectRootDir, wf0.name));
      await fs.writeJson(jmFilename, [task0]);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("finished");
      expect(await readState(wf0.name)).to.equal("finished");
      expect(await readProjectState()).to.equal("finished");
    });
    it("a component which is not run yet: the project is stopped", async ()=>{
      const task0 = await makeRunningTask("100", path.resolve(projectRootDir, wf0.name));
      await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await fs.writeJson(jmFilename, [task0]);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("finished");
      expect(await readProjectState()).to.equal("stopped");
    });
    it("a component in a sub workflow which is not run yet: the project is stopped, also by the old rule", async ()=>{
      const logStateByOldRule = sinon.spy(_internal, "logStateByOldRule");
      const task0 = await makeRunningTask("100", projectRootDir);
      await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf0.name), "task", { x: 10, y: 10 });
      await fs.writeJson(jmFilename, [task0]);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("finished");
      expect(await readProjectState()).to.equal("stopped");
      expect(logStateByOldRule).to.have.been.calledWith(projectRootDir, "stopped", "stopped");
    });
    it("no job is left in the file: the project state is decided from the root workflow", async ()=>{
      wf0.state = "finished";
      await fs.writeJson(path.resolve(projectRootDir, wf0.name, componentJsonFilename), wf0, { spaces: 4 });
      await fs.writeJson(jmFilename, []);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readProjectState()).to.equal("finished");
    });
    it("a disabled component is not counted", async ()=>{
      const task0 = await makeRunningTask("100", path.resolve(projectRootDir, wf0.name));
      const task1 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      task1.disable = true;
      await fs.writeJson(path.resolve(projectRootDir, task1.name, componentJsonFilename), task1, { spaces: 4 });
      await fs.writeJson(jmFilename, [task0]);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readProjectState()).to.equal("finished");
    });

    for (const type of ["for", "while", "foreach", "PS"]) {
      it(`a job in ${type}: ${type} is still running (it has its own end process) and the project is stopped`, async ()=>{
        const loop = await createNewComponent(projectRootDir, projectRootDir, type, { x: 10, y: 10 });
        loop.state = "running";
        await fs.writeJson(path.resolve(projectRootDir, loop.name, componentJsonFilename), loop, { spaces: 4 });
        const task0 = await makeRunningTask("100", path.resolve(projectRootDir, loop.name));
        await fs.writeJson(jmFilename, [task0]);
        await resumeHoldingJobs(projectRootDir, "client-1");
        expect(await readTaskState(task0)).to.equal("finished");
        expect(await readState(loop.name)).to.equal("running");
        expect(await readProjectState()).to.equal("stopped");
      });
    }
    it("a job in an instance of a loop: the instance is written from its children, the loop is still running and the project is stopped", async ()=>{
      const loop = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      loop.state = "running";
      await fs.writeJson(path.resolve(projectRootDir, loop.name, componentJsonFilename), loop, { spaces: 4 });
      const instanceName = `${loop.name}_0`;
      await fs.copy(path.resolve(projectRootDir, loop.name), path.resolve(projectRootDir, instanceName));
      await fs.writeJson(path.resolve(projectRootDir, instanceName, componentJsonFilename),
        Object.assign({}, loop, { name: instanceName, subComponent: true }), { spaces: 4 });
      const task0 = await makeRunningTask("100", path.resolve(projectRootDir, instanceName));
      await fs.writeJson(jmFilename, [task0]);
      await resumeHoldingJobs(projectRootDir, "client-1");
      expect(await readTaskState(task0)).to.equal("finished");
      expect(await readState(instanceName)).to.equal("finished");
      expect(await readState(loop.name)).to.equal("running");
      expect(await readProjectState()).to.equal("stopped");
    });
  });

  describe("operations while holding", ()=>{
    it("only cleanProject is accepted", ()=>{
      expect(allowedOperations.holding).to.deep.equal(["cleanProject"]);
    });
    it("cleanProject stops the monitoring and removes the job manager files", async ()=>{
      await loadHoldingJobs();
      const task0 = await makeRunningTask("100");
      await fs.writeJson(jmFilename, [task0]);
      await setProjectStateOnDisk("holding");
      sinon.stub(_internal, "remoteHost").value({ get: ()=>{
        return hostinfo;
      } });
      sinon.stub(_internal, "createSsh").resolves();
      sinon.stub(_internal, "removeSsh");
      sinon.stub(_internal, "stageOut").resolves();
      //the monitoring does not end until it is canceled
      const cancelJob = sinon.stub(_internal, "cancelJobStatusCheck");
      sinon.stub(_internal, "registerJob").callsFake((h, task)=>{
        return new Promise((resolve)=>{
          cancelJob.withArgs(sinon.match({ jobID: task.jobID })).callsFake(()=>{
            resolve(null);
          });
        });
      });
      const p = resumeHoldingJobs(projectRootDir, "client-1");
      await new Promise((r)=>{
        setTimeout(r, 100);
      });
      await cleanProject(projectRootDir);
      await p;
      expect(cancelJob.calledOnce).to.be.true;
      expect(await fs.pathExists(jmFilename)).to.be.false;
      //cleanProject resets the project, the end of the monitoring must not overwrite it
      expect(await readProjectState()).to.equal("not-started");
    });
  });
});
