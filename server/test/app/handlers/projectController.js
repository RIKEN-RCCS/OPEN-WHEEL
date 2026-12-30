/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import fs from "fs-extra";
import sinon from "sinon";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinonChai from "sinon-chai";
chai.use(sinonChai);
import chaiAsPromised from "chai-as-promised";
chai.use(chaiAsPromised);

//testee
import { _internal, onProjectOperation } from "../../../app/handlers/projectController.js";
import { onSaveFile } from "../../../app/handlers/rapid.js";
import allowedOperations from "../../../../common/allowedOperations.js";

//helper functions
import { _internal as coreProjectControllerInternal } from "../../../app/core/projectController.js";
import Dispatcher from "../../../app/core/dispatcher.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addLink } from "../../../app/core/componentLinks.js";
import { updateComponentPos } from "../../../app/core/updateComponent.js";
import { getComponentDir, readComponentJson } from "../../../app/core/componentJsonIO.js";
import { componentJsonFilename } from "../../../app/db/db.js";
import { getProjectJson, getProjectState, setProjectState, updateProjectROStatus } from "../../../app/core/projectJsonFileOperator.js";
import { gitAdd, gitCommit, gitPromise } from "../../../app/core/gitOperator2.js";
import { updateComponentProperty } from "../../testUtil.js";
import { eventEmitters } from "../../../app/core/global.js";
import { scriptName, scriptHeader, pwdCmd, exit } from "../../testScript.js";
import { onUpdateComponent } from "../../../app/handlers/workflowEditor.js";

const scriptPwd = `${scriptHeader}\n${pwdCmd}`;

/**
 * Wait until a project's dispatch has fully wound down after its ack has already
 * fired. onRunProject/onContinueProject fire-and-forget the actual dispatch
 * (runDispatcher), whose finally block calls ack (via sendWorkflow) *before*
 * eventEmitters.delete runs (removeSsh/removeAllJWTServerPassphrase only run there
 * too if runProject() itself threw before reaching its own cleanup - otherwise
 * runProject() already handled them), and dispatcher
 * itself never awaits individual task execution (by design, so a canceled task
 * isn't left blocked forever inside it) - so a test that only awaits the ack can
 * still race the next test's beforeEach (which removes/recreates projectRootDir)
 * against trailing dispatcher/task cleanup work, intermittently crashing with
 * ENOENT on stale .git/objects files. Poll for the eventEmitter runDispatcher
 * registers for the run (and clears right before its own trailing cleanup) as a
 * best-effort signal, then add a short fixed grace period on top for any other
 * fire-and-forgotten work outside that scope.
 * @param {string} projectRootDir - project's root path
 * @param {number} timeoutMs - give up polling and move on to the grace period after this long
 */
async function drainProjectDispatch(projectRootDir, timeoutMs = 5000) {
  const start = Date.now();
  while (eventEmitters.has(projectRootDir) && Date.now() - start < timeoutMs) {
    await new Promise((resolve)=>{
      setTimeout(resolve, 10);
    });
  }
  await new Promise((resolve)=>{
    setTimeout(resolve, 200);
  });
}

describe("UT for projectController handlers", function () {
  this.timeout(0);

  const testDirRoot = "WHEEL_TEST_TMP_PROJECTCONTROLLER";
  const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

  describe("common/allowedOperations.js", ()=>{
    it("allows runProject from stopped, failed, and unknown", ()=>{
      expect(allowedOperations.stopped).to.include("runProject");
      expect(allowedOperations.failed).to.include("runProject");
      expect(allowedOperations.unknown).to.include("runProject");
    });
    it("does not allow runProject from running", ()=>{
      expect(allowedOperations.running).to.not.include("runProject");
    });
  });

  describe("#selectRunHandler", ()=>{
    it("selects onRunProject for a fresh (not-started) project", ()=>{
      expect(_internal.selectRunHandler("not-started")).to.equal(_internal.onRunProject);
    });
    it("selects onContinueProject to resume a stopped project", ()=>{
      expect(_internal.selectRunHandler("stopped")).to.equal(_internal.onContinueProject);
    });
    it("selects onContinueProject to resume a failed project", ()=>{
      expect(_internal.selectRunHandler("failed")).to.equal(_internal.onContinueProject);
    });
    it("selects onContinueProject to resume an unknown-state project", ()=>{
      expect(_internal.selectRunHandler("unknown")).to.equal(_internal.onContinueProject);
    });
  });

  describe("#onContinueProject (real run on an empty workflow)", ()=>{
    beforeEach(async ()=>{
      await fs.remove(testDirRoot);
      await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
      await setProjectState(projectRootDir, "stopped");
    });
    after(async ()=>{
      await fs.remove(testDirRoot);
    });

    it("commits with 'project continuing' (not 'project starting') and finishes the (empty) run", async ()=>{
      await new Promise((resolve)=>{
        _internal.onContinueProject("client1", projectRootDir, resolve);
      });
      const output = await gitPromise(projectRootDir, ["log", "-1", "--pretty=%s"], projectRootDir);
      expect(output.trim()).to.equal("auto saved: project continuing");
      expect(await getProjectState(projectRootDir)).to.equal("finished");
    });

    it("unlocks the project for editing once the run finishes successfully", async ()=>{
      await new Promise((resolve)=>{
        _internal.onContinueProject("client1", projectRootDir, resolve);
      });
      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.readOnly).to.be.false;
    });
  });

  describe("#unlockIfFinished", ()=>{
    beforeEach(async ()=>{
      await fs.remove(testDirRoot);
      await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    });
    after(async ()=>{
      await fs.remove(testDirRoot);
    });

    it("unlocks readOnly when the project state is finished", async ()=>{
      await setProjectState(projectRootDir, "finished");
      await _internal.unlockIfFinished(projectRootDir);
      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.readOnly).to.be.false;
    });

    it("keeps the project locked when the state is failed", async ()=>{
      await updateProjectROStatus(projectRootDir, true);
      await setProjectState(projectRootDir, "failed");
      await _internal.unlockIfFinished(projectRootDir);
      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.readOnly).to.be.true;
    });

    it("keeps the project locked when the state is unknown (e.g. a stage-out that never completed)", async ()=>{
      await updateProjectROStatus(projectRootDir, true);
      await setProjectState(projectRootDir, "unknown");
      await _internal.unlockIfFinished(projectRootDir);
      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.readOnly).to.be.true;
    });
  });

  describe("#onStopProject", ()=>{
    beforeEach(async ()=>{
      await fs.remove(testDirRoot);
      await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    });
    after(async ()=>{
      await fs.remove(testDirRoot);
    });

    it("explicitly locks the project for editing", async ()=>{
      await _internal.onStopProject(projectRootDir);
      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.readOnly).to.be.true;
      expect(projectJson.state).to.equal("stopped");
    });
  });
});

describe("project Controller handler UT", function () {
  this.timeout(60000);

  const testDirRoot = "WHEEL_TEST_TMP";
  const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    coreProjectControllerInternal.rootDispatchers.clear();
    eventEmitters.delete(projectRootDir);
  });

  afterEach(()=>{
    sinon.restore();
    coreProjectControllerInternal.rootDispatchers.clear();
    eventEmitters.delete(projectRootDir);
  });

  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("an operation which is not allowed in the state of the project", ()=>{
    it("should be ignored without calling its handler", async ()=>{
      const onStopProject = sinon.stub(_internal, "onStopProject").resolves();
      const ack = sinon.stub();
      //stopProject is allowed only while running
      await onProjectOperation("test-client-id", projectRootDir, "stopProject", ack);
      await new Promise((resolve)=>{
        setTimeout(resolve, 200);
      });
      expect(onStopProject).not.to.have.been.called;
      expect(ack).not.to.have.been.called;
      expect(await getProjectState(projectRootDir)).to.equal("not-started");
    });
  });

  describe("[reproduction] a task fails and the project stops as a result", ()=>{
    let task0;
    beforeEach(async ()=>{
      task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task0.name, scriptName), `${scriptPwd}\n${exit(1)}`);
    });

    it("should conclude the project as 'failed' and must not have prj.wheel.json's staged state clobbered back to 'stopped' by the redundant taskStateChanged listener", async ()=>{
      //this exercises the real production code path: handlers/projectController.js#onRunProject
      //registers a "taskStateChanged" listener which forcibly stops the whole project as soon as
      //any task fails. that listener races against the dispatcher's own natural completion, which
      //already concludes the project as "failed" and stages prj.wheel.json accordingly. the
      //listener used to unconditionally overwrite that already-concluded state with "stopped" and
      //re-stage prj.wheel.json a second, redundant time.
      //NOTE: await the ack (fired once the whole run truly finishes), not onRunProject's own
      //returned promise - onRunProject intentionally does not await the actual dispatch once
      //validation passes (a run can take a long time), so its own promise settles as soon as
      //the run starts, not when it finishes.
      await new Promise((resolve)=>{
        _internal.onRunProject("test-client-id", projectRootDir, resolve);
      });
      await drainProjectDispatch(projectRootDir);

      const state = await getProjectState(projectRootDir);
      expect(state).to.equal("failed");
    });
  });

  describe("the task after a failed task must not be dispatched", ()=>{
    let task0;
    let task1;
    beforeEach(async ()=>{
      task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      task1 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 200 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await updateComponentProperty(projectRootDir, task1.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task0.name, scriptName), `${scriptPwd}\n${exit(1)}`);
      await fs.outputFile(path.join(projectRootDir, task1.name, scriptName), scriptPwd);
      await addLink(projectRootDir, task0.ID, task1.ID);
    });

    it("should stop the project without waiting for the task state list to be sent", async ()=>{
      //the task state list is sent after walking the whole project directory, which takes a while
      //in a large project. Abort the rest of the project without waiting for it.
      const sendTaskStateList = _internal.sendTaskStateList;
      sinon.stub(_internal, "sendTaskStateList").callsFake(async (dir)=>{
        await new Promise((resolve)=>{
          setTimeout(resolve, 2000);
        });
        return sendTaskStateList(dir);
      });
      await new Promise((resolve)=>{
        _internal.onRunProject("test-client-id", projectRootDir, resolve);
      });
      await drainProjectDispatch(projectRootDir);

      expect(await getProjectState(projectRootDir)).to.equal("failed");
      const componentDir = await getComponentDir(projectRootDir, task1.ID, true);
      expect((await readComponentJson(componentDir)).state).to.equal("not-started");
    });
  });

  describe("a task in the unknown state stops the project (\"unknown\" was misspelled)", ()=>{
    let task0;
    beforeEach(async ()=>{
      task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task0.name, scriptName), `${scriptHeader}\nsleep 10\n`);
    });

    it("should stop the rest of the project as for a failed task", async ()=>{
      //a task becomes unknown when its job state can not be checked. Report the running task as
      //unknown, as executerManager does, through the event emitter of the run.
      //the listener is attached when the emitter is registered; polling for the emitter can
      //miss the dispatch of the task on a busy machine
      const reported = new Promise((resolve)=>{
        const originalSet = eventEmitters.set.bind(eventEmitters);
        sinon.stub(eventEmitters, "set").callsFake((key, ee)=>{
          if (key === projectRootDir) {
            ee.once("taskDispatched", async (task)=>{
              //the state of the project is decided from the component JSON files, write it as the
              //executer does before it emits the event. The file may be being written by the
              //dispatcher, so read it as WHEEL does (readJsonGreedy retries a partly written file)
              const unknownTask = { ...task, state: "unknown", ignoreFailure: false };
              const filename = path.resolve(task.workingDir, componentJsonFilename);
              await fs.writeJson(filename, Object.assign(await readComponentJson(task.workingDir), { state: "unknown" }), { spaces: 4 });
              ee.emit("taskStateChanged", unknownTask);
              resolve();
            });
          }
          return originalSet(key, ee);
        });
      });
      const start = Date.now();
      await new Promise((resolve)=>{
        _internal.onRunProject("test-client-id", projectRootDir, resolve);
      });
      await reported;
      await drainProjectDispatch(projectRootDir, 20000);
      expect(await getProjectState(projectRootDir)).to.equal("unknown");
      //the project is stopped without waiting for the end of the task
      expect(Date.now() - start).to.be.below(9000);
    });
  });

  describe("[reproduction] running a project with an invalid component is rejected before it starts", ()=>{
    it("should not run the project and should ack with the validation error report, not a boolean", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "localhost");
      await updateComponentProperty(projectRootDir, hpciss.ID, "storagePath", projectRootDir);

      const ack = sinon.stub();
      await _internal.onRunProject("test-client-id", projectRootDir, ack);

      //the client's ack callback treats a truthy value as success, so this must NOT
      //be a plain boolean - it must be the array of {ID, name, errors} entries from
      //validateComponents, so the client can recognize it and show the validation
      //error dialog instead of silently treating rejection as acceptance.
      expect(ack).to.have.been.calledOnce;
      const report = ack.firstCall.args[0];
      expect(report).to.be.an("array").that.is.not.empty;
      expect(report.some((entry)=>{
        return entry.errors.some((e)=>{
          return e.message.includes("must not be localhost");
        });
      })).to.be.true;

      //the project must never actually have started running
      const state = await getProjectState(projectRootDir);
      expect(state).to.equal("not-started");
    });
  });

  describe("[reproduction] projectOperator (the real 'projectOperation' socket handler) must not ack(true) before a validation-rejected runProject's real ack", ()=>{
    it("should ack exactly once, with the validation error report - not first with a false 'accepted'", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "localhost");
      await updateComponentProperty(projectRootDir, hpciss.ID, "storagePath", projectRootDir);

      //this exercises the real production entry point (handlers/projectController.js#onProjectOperation
      //-> projectOperator), not onRunProject directly. projectOperator deliberately does not await the
      //actual dispatch once validation passes, since a run can take a long time - but it must still
      //await validation itself, so a rejection's ack(errors) is the one the client actually receives.
      //a socket.io ack callback only ever delivers its first invocation to the client, so if
      //projectOperator's own unconditional ack(true) fired first (the bug this guards against), the
      //client would see "accepted" and never learn the run was actually rejected.
      //NOTE: onProjectOperation() itself only submits the operation to an internal queue
      //(simple-batch-system) and its own returned promise settles on submission, not on the queued
      //job's actual completion - the real ack is delivered later, asynchronously, from inside
      //projectOperator once the queue dispatches it. so wait on ack itself, not on onProjectOperation's
      //return value.
      const ack = sinon.stub();
      const firstAck = new Promise((resolve)=>{
        ack.callsFake(resolve);
      });
      onProjectOperation("test-client-id", projectRootDir, "runProject", ack);
      await firstAck;
      //give any wrongly-fired second ack call (the bug this test guards against) a chance to land
      //before asserting calledOnce
      await new Promise((resolve)=>{
        setTimeout(resolve, 50);
      });

      expect(ack).to.have.been.calledOnce;
      const report = ack.firstCall.args[0];
      expect(report).to.be.an("array").that.is.not.empty;
      expect(report.some((entry)=>{
        return entry.errors.some((e)=>{
          return e.message.includes("must not be localhost");
        });
      })).to.be.true;

      //the project must never actually have started running
      const state = await getProjectState(projectRootDir);
      expect(state).to.equal("not-started");
    });
  });

  describe("[reproduction] a component disabled after run finished can not be cleaned up", ()=>{
    let task0, task1;
    beforeEach(async ()=>{
      task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task0.name, scriptName), `${scriptPwd}\n${exit(0)}`);

      task1 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 100 });
      await updateComponentProperty(projectRootDir, task1.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task1.name, scriptName), `${scriptPwd}\n${exit(0)}`);

      await addLink(projectRootDir, task0.ID, task1.ID);
    });

    it("should discard the post-run 'disable' flag and return the component to an editable not-started state after cleanProject", async ()=>{
      //1. run the project to completion (this is what commits the pre-run state to HEAD)
      //await the ack (fired once the whole run truly finishes) rather than onRunProject's
      //own returned promise - see the "task fails" test above for why.
      await new Promise((resolve)=>{
        _internal.onRunProject("test-client-id", projectRootDir, resolve);
      });
      await drainProjectDispatch(projectRootDir);
      const stateAfterRun = await getProjectState(projectRootDir);
      expect(stateAfterRun).to.equal("finished");

      //2. after the run finished, disable one of the two components
      //(this mirrors what the client does through the "updateComponent" handler:
      //it writes cmp.wheel.json and stages it with git add, without committing)
      await updateComponentProperty(projectRootDir, task1.ID, "disable", true);

      const task1DirBeforeCleanup = await getComponentDir(projectRootDir, task1.ID, true);
      const task1JsonBeforeCleanup = await readComponentJson(task1DirBeforeCleanup);
      expect(task1JsonBeforeCleanup.disable).to.equal(true);

      //3. clean-up the project - this must discard everything that happened since the
      //last commit (the whole run AND the post-run "disable" edit), bringing the
      //project back to the pre-run, not-started, editable state.
      const cleanAck = sinon.stub();
      await _internal.onCleanProject("test-client-id", projectRootDir, cleanAck);

      const projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.state).to.equal("not-started");

      const task1Dir = await getComponentDir(projectRootDir, task1.ID, true);
      const task1Json = await readComponentJson(task1Dir);
      expect(task1Json.disable, "'disable' flag set after the run must be discarded by cleanProject").to.not.equal(true);
      expect(task1Json.state).to.equal("not-started");

      const task0Dir = await getComponentDir(projectRootDir, task0.ID, true);
      const task0Json = await readComponentJson(task0Dir);
      expect(task0Json.state).to.equal("not-started");

      //4. the project must be editable again after cleanup (e.g. re-running must be possible)
      expect(await getProjectState(projectRootDir)).to.equal("not-started");
      expect(projectJson.readOnly).to.not.equal(true);

      //5. and it must actually be possible to edit the component again (this is the other
      //half of the reported symptom: "clean-up後に変更ができない状態になる" - after
      //clean-up, further changes can not be made)
      const rootWFJson = await readComponentJson(projectRootDir);
      const updated = { ...task1Json, description: "edited after cleanup" };
      const updateResult = await new Promise((resolve, reject)=>{
        onUpdateComponent(projectRootDir, task1.ID, updated, rootWFJson.ID, (rt)=>{
          if (rt instanceof Error) {
            reject(rt);
          } else {
            resolve(rt);
          }
        });
      });
      expect(updateResult).to.not.be.an.instanceof(Error);
      const task1JsonAfterEdit = await readComponentJson(task1Dir);
      expect(task1JsonAfterEdit.description).to.equal("edited after cleanup");
    });
  });

  describe("[reproduction] project can not be reverted after moving a component post-run and clean", ()=>{
    let task0;
    let originalPos;
    beforeEach(async ()=>{
      task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      originalPos = { ...task0.pos };
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, task0.name, scriptName), `${scriptPwd}\n${exit(0)}`);
    });

    it("should end up 'not-started' and NOT readOnly after cleanProject, even though a component was moved after the run finished, and saveProject must succeed afterwards", async ()=>{
      const clientID = "test-client-id";

      //1. run the project to completion ("finished")
      //await the ack (fired once the whole run truly finishes) rather than onRunProject's
      //own returned promise - see the "task fails" test above for why.
      await new Promise((resolve)=>{
        _internal.onRunProject(clientID, projectRootDir, resolve);
      });
      await drainProjectDispatch(projectRootDir);
      let projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.state).to.equal("finished");
      expect(projectJson.readOnly).to.equal(false);

      //2. move the task component (position change only) after the run has finished
      await updateComponentPos(projectRootDir, task0.ID, { x: 999, y: 999 });
      const componentDir = await getComponentDir(projectRootDir, task0.ID, true);
      const movedComponent = await readComponentJson(componentDir);
      expect(movedComponent.pos).to.deep.equal({ x: 999, y: 999 });

      //3. click "cleanup project"
      await _internal.onCleanProject(clientID, projectRootDir);

      //4. project must be back to a fully editable "not-started" state, and the position
      //change from step 2 must have been discarded. NOTE: readOnly is checked for falsiness
      //(not strict `false`) because cleanProject reverts prj.wheel.json to the pre-run git
      //commit, which (on a project's first run) never had a "readOnly" key staged into it at
      //all - so the reverted file legitimately has readOnly === undefined rather than false.
      //Both are treated as "not read-only" by onSaveProject's `if (readOnly)` check and by the
      //client, so undefined is an acceptable - if slightly untidy - outcome here.
      projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.state).to.equal("not-started");
      expect(projectJson.readOnly).to.not.equal(true);
      const revertedComponent = await readComponentJson(componentDir);
      expect(revertedComponent.pos).to.deep.equal(originalPos);

      //5. saving after clean must succeed - it must NOT be rejected as read-only
      const saveAck = sinon.stub();
      await _internal.onSaveProject(projectRootDir, saveAck);
      expect(saveAck).to.not.have.been.calledWith(sinon.match.instanceOf(Error));

      projectJson = await getProjectJson(projectRootDir);
      expect(projectJson.state).to.equal("not-started");
      expect(projectJson.readOnly).to.not.equal(true);
    });
  });

  describe("[reproduction] a text-editor save that is still in flight when the project starts (the project was not committed at the start of the run)", ()=>{
    const targetFilename = "editedByTextEditor.txt";
    const initialContent = "initial content written before the project starts\n";
    const editedContent = "content edited via the in-app text editor\n";

    beforeEach(async ()=>{
      //simulate a file that already exists in the project and is tracked by git,
      //as if it had been created and committed on a previous occasion
      await fs.outputFile(path.join(projectRootDir, targetFilename), initialContent);
      await gitAdd(projectRootDir, targetFilename);
      await gitCommit(projectRootDir, "add file to be edited later");
    });

    it("should include the text-editor's edited content in the 'auto saved: project starting' commit even when onRunProject is triggered immediately after saving (no await)", async ()=>{
      //this reproduces a real client interaction: the text editor's "saveFile" socket event is
      //fired, but rapid.js#onSaveFile debounces the actual write+gitAdd by SAVE_FILE_DEBOUNCE_MS
      //(10 seconds) internally and only resolves its callback once that timer fires. The client
      //does not (and, realistically, often will not) wait for that ack before letting the user
      //immediately click "run project" - so intentionally do NOT await it before calling
      //onRunProject below, to exercise that exact race.
      const saveFileSettled = new Promise((resolve)=>{
        onSaveFile(projectRootDir, targetFilename, projectRootDir, editedContent, resolve);
      });

      const ack = sinon.stub();
      await _internal.onRunProject("test-client-id", projectRootDir, ack);

      const committedContent = await gitPromise(projectRootDir, ["show", `HEAD:${targetFilename}`], projectRootDir);
      expect(committedContent).to.equal(editedContent);

      //NOTE: only wait for the debounced save (and the run's own dispatch) to fully settle
      //*after* the assertions above - the whole point of this test is that onRunProject must
      //not have needed to wait for it. But this test must not itself exit (letting later tests'
      //beforeEach remove/recreate this same projectRootDir) while that ~10s debounced
      //write+gitAdd, or this run's fire-and-forgotten dispatch, are still in flight - either
      //would then crash with an unhandled ENOENT on a since-removed directory.
      await saveFileSettled;
      await drainProjectDispatch(projectRootDir);
    });
  });

  describe("a text-editor save that is still pending when the project is saved (the content before the edit was committed)", ()=>{
    const targetFilename = "editedByTextEditor.txt";
    const initialContent = "initial content written before the edit\n";
    const editedContent = "content edited via the in-app text editor\n";

    beforeEach(async ()=>{
      await fs.outputFile(path.join(projectRootDir, targetFilename), initialContent);
      await gitAdd(projectRootDir, targetFilename);
      await gitCommit(projectRootDir, "add file to be edited later");
    });

    it("should include the text-editor's edited content in the commit of onSaveProject called within the debounce time", async ()=>{
      //same as the case above (a save still in flight when the project starts), but the user clicks "save" instead of "run"
      const saveFileSettled = new Promise((resolve)=>{
        onSaveFile(projectRootDir, targetFilename, projectRootDir, editedContent, resolve);
      });
      const ack = sinon.stub();
      await _internal.onSaveProject(projectRootDir, ack);
      const committedContent = await gitPromise(projectRootDir, ["show", `HEAD:${targetFilename}`], projectRootDir);
      //wait for the debounced save before the next test removes the project directory
      await saveFileSettled;
      expect(committedContent).to.equal(editedContent);
    });
  });

  describe("[reproduction] removeExecuters/removeTransferrers are not released on runDispatcher's fatal-error path", ()=>{
    it("should call removeExecuters/removeTransferrers as well as removeSsh when runProject() throws before ever reaching its own cleanup", async ()=>{
      //simulate rootDispatcher.start() itself rejecting (e.g. a bug in the dispatch loop
      //itself, not a task failure) - this is the one path where runProject() throws before
      //ever reaching its own removeSsh/removeExecuters/removeTransferrers teardown, so
      //runDispatcher()'s own catch block is the last chance to release these resources.
      sinon.stub(Dispatcher.prototype, "start").rejects(new Error("dummy dispatch failure"));
      const removeExecutersStub = sinon.stub(coreProjectControllerInternal, "removeExecuters");
      const removeTransferrersStub = sinon.stub(coreProjectControllerInternal, "removeTransferrers");
      const removeSshStub = sinon.stub(coreProjectControllerInternal, "removeSsh");

      await new Promise((resolve)=>{
        _internal.onRunProject("test-client-id", projectRootDir, resolve);
      });
      await drainProjectDispatch(projectRootDir);

      sinon.assert.calledOnceWithExactly(removeSshStub, projectRootDir);
      sinon.assert.calledOnceWithExactly(removeExecutersStub, projectRootDir);
      sinon.assert.calledOnceWithExactly(removeTransferrersStub, projectRootDir);
    });
  });

  describe("[reproduction] onCleanProject must reconnect SSH before running deferred cleanups", ()=>{
    it("should reconnect ssh for every remotehost with a pending deferred cleanup, run them, then disconnect again", async ()=>{
      //stopProject() leaves the deferredCleanupRegistry populated
      //but has already unconditionally disconnected every SSH connection - so by the time the
      //user clicks "clean", runDeferredCleanups() can not just be called directly (it would
      //throw "ssh instance is not registerd for the project"). onCleanProject must reconnect
      //first, using the same remotehost.json entry runDispatcher() itself would have used.
      const clientID = "test-client-id";
      const hostinfoA = { id: "hostA", name: "hostA-name" };
      sinon.stub(_internal, "getDeferredCleanupRemotehostIDs").returns(["hostA"]);
      sinon.stub(_internal, "remoteHost").value({
        get: sinon.stub().withArgs("hostA")
          .returns(hostinfoA)
      });
      const createSshStub = sinon.stub(_internal, "createSsh").resolves({});
      const runDeferredCleanupsStub = sinon.stub(_internal, "runDeferredCleanups").resolves();
      const removeSshStub = sinon.stub(_internal, "removeSsh");

      await _internal.onCleanProject(clientID, projectRootDir);

      sinon.assert.calledOnceWithExactly(createSshStub, projectRootDir, "hostA-name", hostinfoA, clientID, false);
      sinon.assert.calledOnceWithExactly(runDeferredCleanupsStub, projectRootDir);
      sinon.assert.calledOnceWithExactly(removeSshStub, projectRootDir);
      sinon.assert.callOrder(createSshStub, runDeferredCleanupsStub, removeSshStub);
    });

    it("should not attempt any SSH reconnection when there are no pending deferred cleanups", async ()=>{
      sinon.stub(_internal, "getDeferredCleanupRemotehostIDs").returns([]);
      const createSshStub = sinon.stub(_internal, "createSsh");
      const runDeferredCleanupsStub = sinon.stub(_internal, "runDeferredCleanups");
      const removeSshStub = sinon.stub(_internal, "removeSsh");

      await _internal.onCleanProject("test-client-id", projectRootDir);

      expect(createSshStub.called).to.be.false;
      expect(runDeferredCleanupsStub.called).to.be.false;
      expect(removeSshStub.called).to.be.false;
    });
  });
});

describe("#onWorkflowScreenConnected (holding state)", ()=>{
  afterEach(()=>{
    sinon.restore();
  });
  it("resumes the monitoring of a holding project with the connected client", async ()=>{
    const { onWorkflowScreenConnected } = await import("../../../app/handlers/projectController.js");
    const resume = sinon.stub(_internal, "resumeHoldingJobs").resolves(null);
    await onWorkflowScreenConnected("client-1", "/proj/a");
    expect(resume).to.have.been.calledOnceWithExactly("/proj/a", "client-1");
  });
  it("sends the project and the workflow to the clients after the project leaves holding", async ()=>{
    const { onWorkflowScreenConnected } = await import("../../../app/handlers/projectController.js");
    sinon.stub(_internal, "resumeHoldingJobs").resolves("stopped");
    const sendWorkflow = sinon.stub(_internal, "sendWorkflow").resolves();
    const sendTaskStateList = sinon.stub(_internal, "sendTaskStateList").resolves();
    const sendProjectJson = sinon.stub(_internal, "sendProjectJson").resolves();
    sinon.stub(_internal, "sendComponentTree").resolves();
    await onWorkflowScreenConnected("client-1", "/proj/a");
    expect(sendProjectJson).to.have.been.calledWith("/proj/a");
    expect(sendWorkflow).to.have.been.calledWith(null, "/proj/a");
    expect(sendTaskStateList).to.have.been.calledWith("/proj/a");
  });
  it("sends nothing if the project was not holding", async ()=>{
    const { onWorkflowScreenConnected } = await import("../../../app/handlers/projectController.js");
    sinon.stub(_internal, "resumeHoldingJobs").resolves(null);
    const sendProjectJson = sinon.stub(_internal, "sendProjectJson").resolves();
    await onWorkflowScreenConnected("client-1", "/proj/a");
    expect(sendProjectJson).not.to.have.been.called;
  });
});
