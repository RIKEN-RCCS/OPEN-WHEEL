/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//T1 replacement of test/cypress/e2e/tutorial/tutorialAdvanced{If,Loop,ParameterStudy,Storage}.cy.js
//(tutorial-logic) and the Cypress E2E of the status icons of a finished PS (both
//removed). The workflows of the advanced tutorial
//(documentMD/user_guide/_tutorial/2_advanced_tutorial) are built with real files and really run.
import path from "path";
import os from "os";
import fs from "fs-extra";
import sinon from "sinon";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;

import { _internal, runProject, cleanProject } from "../../../app/core/projectController.js";
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { updateComponentProperty } from "../../testUtil.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addInputFile, addOutputFile } from "../../../app/core/componentFiles.js";
import { addLink, addFileLink } from "../../../app/core/componentLinks.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { gitAdd, gitCommit } from "../../../app/core/gitOperator2.js";
import { eventEmitters as globalEventEmitters } from "../../../app/core/global.js";
import { scriptName, scriptHeader } from "../../testScript.js";

const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

/**
 * create task with a script
 * @param {string} parentDir - parent component's directory
 * @param {string} body - script body
 * @returns {Promise<object>} - created component
 */
async function createTask(parentDir, body) {
  const task = await createNewComponent(projectRootDir, parentDir, "task", { x: 10, y: 10 });
  await updateComponentProperty(projectRootDir, task.ID, "script", scriptName);
  await fs.outputFile(path.join(parentDir, task.name, scriptName), `${scriptHeader}\n${body}\n`);
  return task;
}

/**
 * read component.json
 * @param {...string} names - path from the project root
 * @returns {Promise<object>} - component JSON
 */
async function readComponent(...names) {
  return fs.readJson(path.join(projectRootDir, ...names, componentJsonFilename));
}

/**
 * read project state
 * @returns {Promise<string>} - state in project JSON
 */
async function projectState() {
  return (await fs.readJson(path.join(projectRootDir, projectJsonFilename))).state;
}

describe("advanced tutorial workflows with real execution", function () {
  this.timeout(0);
  if (process.platform === "win32") {
    return;
  }
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    globalEventEmitters.set(projectRootDir, { emit: sinon.stub() });
    _internal.rootDispatchers.clear();
  });
  afterEach(()=>{
    sinon.restore();
    globalEventEmitters.delete(projectRootDir);
    _internal.rootDispatchers.clear();
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("1. conditional branch (if)", ()=>{
    [[0, "task1", "task0"], [1, "task0", "task1"]].forEach(([rt, ran, notRan])=>{
      it(`check.sh exits ${rt}: only ${ran} runs`, async ()=>{
        //task0 is the else-branch, task1 is the if-branch
        await createTask(projectRootDir, "echo task0 > task0_ran.txt");
        await createTask(projectRootDir, "echo task1 > task1_ran.txt");
        const task0 = await readComponent("task0");
        const task1 = await readComponent("task1");
        const if0 = await createNewComponent(projectRootDir, projectRootDir, "if", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, if0.ID, "condition", "check.sh");
        await fs.outputFile(path.join(projectRootDir, "if0", "check.sh"), `${scriptHeader}\nexit ${rt}\n`);
        await addLink(projectRootDir, if0.ID, task0.ID, true);
        await addLink(projectRootDir, if0.ID, task1.ID);

        await runProject(projectRootDir);
        expect(await projectState()).to.equal("finished");
        expect(await fs.pathExists(path.join(projectRootDir, ran, `${ran}_ran.txt`))).to.be.true;
        expect(await fs.pathExists(path.join(projectRootDir, notRan, `${notRan}_ran.txt`))).to.be.false;
        expect((await readComponent(ran)).state).to.equal("finished");
        expect((await readComponent(notRan)).state).to.equal("not-started");
      });
    });
  });

  describe("2. loop (for)", ()=>{
    it("for loop (start=1, end=5, step=2) runs its inner task at indices 1, 3, 5", async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 5);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 2);
      await createTask(path.join(projectRootDir, "for0"), "echo $WHEEL_CURRENT_INDEX >> indices.txt");

      await runProject(projectRootDir);
      expect(await projectState()).to.equal("finished");
      //the last instance is copied back to the original directory
      const indices = await fs.readFile(path.join(projectRootDir, "for0", "task0", "indices.txt"), "utf-8");
      expect(indices.trim().split("\n")).to.deep.equal(["1", "3", "5"]);
    });
  });

  describe("3. parameter study", ()=>{
    it("PS fans a task out over a list parameter (foo, bar, baz)", async ()=>{
      await createNewComponent(projectRootDir, projectRootDir, "PS", { x: 10, y: 10 });
      const task0 = await createTask(path.join(projectRootDir, "PS0"), "echo {{ number }} > result.txt");
      await fs.writeJson(path.join(projectRootDir, "PS0", "parameterSetting.json"), {
        version: 2,
        targetFiles: [{ targetNode: task0.ID, targetName: scriptName }],
        target_param: [{ keyword: "number", list: ["foo", "bar", "baz"] }],
        scatter: [],
        gather: []
      });

      await runProject(projectRootDir);
      expect(await projectState()).to.equal("finished");

      for (const value of ["foo", "bar", "baz"]) {
        const result = await fs.readFile(path.join(projectRootDir, `PS0_number_${value}`, "task0", "result.txt"), "utf-8");
        expect(result.trim()).to.equal(value);
      }
      const ps0 = await readComponent("PS0");
      expect(ps0).to.include({ state: "finished", numTotal: 3, numFinished: 3, numFailed: 0 });
    });
    it("PS component and the task inside it both have \"finished\" state after the project reaches finished", async ()=>{
      await createNewComponent(projectRootDir, projectRootDir, "PS", { x: 10, y: 10 });
      await fs.outputFile(path.join(projectRootDir, "PS0", "run.sh"), "VALUE={{ value }}");
      await fs.writeJson(path.join(projectRootDir, "PS0", "parameterSetting.json"), {
        version: 2,
        targetFiles: ["run.sh"],
        target_param: [{ keyword: "value", min: 1, max: 1, step: 1 }],
        scatter: [],
        gather: []
      });
      const task0 = await createTask(path.join(projectRootDir, "PS0"), "echo hoge > result.txt");
      await addOutputFile(projectRootDir, task0.ID, "result.txt");

      await runProject(projectRootDir);
      expect(await projectState()).to.equal("finished");
      expect(await readComponent("PS0")).to.include({ state: "finished", numFinished: 1, numFailed: 0 });
      //the client shows the task in the template directory
      expect((await readComponent("PS0", "task0")).state).to.equal("finished");
    });
  });

  describe("4. storage", ()=>{
    let storagePath;
    beforeEach(async ()=>{
      storagePath = await fs.mkdtemp(path.join(os.tmpdir(), "wheel_tutorial_storage_"));
    });
    afterEach(async ()=>{
      await fs.remove(storagePath);
    });
    it("task output accumulates into a storage directory across runs", async ()=>{
      const task0 = await createTask(projectRootDir, "echo foo > foo.txt");
      await addOutputFile(projectRootDir, task0.ID, "*.txt");
      const storage0 = await createNewComponent(projectRootDir, projectRootDir, "storage", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, storage0.ID, "storagePath", storagePath);
      await addInputFile(projectRootDir, storage0.ID, "./");
      await addFileLink(projectRootDir, task0.ID, "*.txt", storage0.ID, "./");
      //the run handler (onRunProject) commits the current state before running, and clean
      //project goes back to that commit
      await gitAdd(projectRootDir, path.join(projectRootDir, "task0", scriptName));
      await gitCommit(projectRootDir);

      await runProject(projectRootDir);
      expect(await projectState()).to.equal("finished");
      expect(await fs.pathExists(path.join(storagePath, "foo.txt"))).to.be.true;

      //clean project removes task0's output but keeps the files in the storage
      await cleanProject(projectRootDir);
      expect(await fs.pathExists(path.join(projectRootDir, "task0", "foo.txt"))).to.be.false;
      expect(await fs.pathExists(path.join(storagePath, "foo.txt"))).to.be.true;

      //change the script and run again
      await fs.outputFile(path.join(projectRootDir, "task0", "run2.sh"), `${scriptHeader}\necho bar > bar.txt\n`);
      await updateComponentProperty(projectRootDir, task0.ID, "script", "run2.sh");
      await gitAdd(projectRootDir, path.join(projectRootDir, "task0", "run2.sh"));
      await gitCommit(projectRootDir);
      await runProject(projectRootDir);
      expect(await projectState()).to.equal("finished");
      expect(await fs.pathExists(path.join(storagePath, "foo.txt"))).to.be.true;
      expect(await fs.pathExists(path.join(storagePath, "bar.txt"))).to.be.true;
    });
  });
});
