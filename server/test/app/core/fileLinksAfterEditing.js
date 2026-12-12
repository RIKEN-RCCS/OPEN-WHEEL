/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//reproduction tests for aicshud/WHEEL#1050: editing a workflow leaves IDs of components that are
//no longer there (or duplicated entries) in the parent's outputFiles[].origin and
//inputFiles[].forwardTo, and the project can not run any more.
//these tests use the real project files (no stubs), one editing operation per test.
import path from "path";
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";

//helper functions
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { updateComponentProperty } from "../../testUtil.js";
import { createNewComponent, removeComponent, pasteComponent } from "../../../app/core/componentOperations.js";
import { addInputFile, addOutputFile } from "../../../app/core/componentFiles.js";
import { addFileLink } from "../../../app/core/componentLinks.js";
import { eventEmitters } from "../../../app/core/global.js";
import { scriptName, scriptHeader } from "../../testScript.js";

//testee
import Dispatcher from "../../../app/core/dispatcher.js";

const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

const readJson = (...dirs)=>{
  return fs.readJson(path.resolve(projectRootDir, ...dirs, componentJsonFilename));
};
const componentIDs = async ()=>{
  const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
  return Object.keys(projectJson.componentPath);
};

describe("file links to and from the parent after editing (aicshud/WHEEL#1050)", function () {
  this.timeout(0);
  let rootWF;
  let wf0;
  let task0;
  let task1;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    rootWF = await fs.readJson(path.resolve(projectRootDir, componentJsonFilename));
    eventEmitters.set(projectRootDir, { emit: sinon.stub() });
    //root: wf0 -> (none), wf0 has task0 and task1 inside
    wf0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
    await addInputFile(projectRootDir, wf0.ID, "in.txt");
    await addOutputFile(projectRootDir, wf0.ID, "out.txt");
    const wf0Dir = path.resolve(projectRootDir, wf0.name);
    task0 = await createNewComponent(projectRootDir, wf0Dir, "task", { x: 10, y: 10 });
    task1 = await createNewComponent(projectRootDir, wf0Dir, "task", { x: 10, y: 100 });

    for (const task of [task0, task1]) {
      await addInputFile(projectRootDir, task.ID, "in.txt");
      await addOutputFile(projectRootDir, task.ID, "out.txt");
    }
  });
  afterEach(()=>{
    eventEmitters.delete(projectRootDir);
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("removing a component", ()=>{
    it("should remove the component from the parent's outputFiles[].origin", async ()=>{
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf0.ID, "out.txt");
      await addFileLink(projectRootDir, task1.ID, "out.txt", wf0.ID, "out.txt");
      await removeComponent(projectRootDir, task1.ID);
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.outputFiles[0].origin).to.deep.equal([{ srcNode: task0.ID, srcName: "out.txt" }]);
    });
    it("should remove the component from the parent's inputFiles[].forwardTo", async ()=>{
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task0.ID, "in.txt");
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task1.ID, "in.txt");
      await removeComponent(projectRootDir, task1.ID);
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.inputFiles[0].forwardTo).to.deep.equal([{ dstNode: task0.ID, dstName: "in.txt" }]);
    });
  });

  describe("adding the same file link twice", ()=>{
    it("should keep one entry in the parent's origin and in the child's dst", async ()=>{
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf0.ID, "out.txt");
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf0.ID, "out.txt");
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.outputFiles[0].origin).to.deep.equal([{ srcNode: task0.ID, srcName: "out.txt" }]);
      const task0Json = await readJson(wf0.name, task0.name);
      expect(task0Json.outputFiles[0].dst).to.deep.equal([{ dstNode: wf0.ID, dstName: "out.txt", forceCopy: false }]);
    });
    it("should keep one entry in the parent's forwardTo and in the child's src", async ()=>{
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task0.ID, "in.txt");
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task0.ID, "in.txt");
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.inputFiles[0].forwardTo).to.deep.equal([{ dstNode: task0.ID, dstName: "in.txt" }]);
      const task0Json = await readJson(wf0.name, task0.name);
      expect(task0Json.inputFiles[0].src).to.deep.equal([{ srcNode: wf0.ID, srcName: "in.txt" }]);
    });
  });

  describe("moving (cut and paste) a component out of the parent", ()=>{
    it("should remove the component from the old parent's outputFiles[].origin", async ()=>{
      await addFileLink(projectRootDir, task1.ID, "out.txt", wf0.ID, "out.txt");
      await pasteComponent(projectRootDir, { type: "cut", ID: task1.ID }, rootWF.ID, { x: 200, y: 200 });
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.outputFiles[0].origin).to.deep.equal([]);
    });
    it("should remove the component from the old parent's inputFiles[].forwardTo", async ()=>{
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task1.ID, "in.txt");
      await pasteComponent(projectRootDir, { type: "cut", ID: task1.ID }, rootWF.ID, { x: 200, y: 200 });
      const wf0Json = await readJson(wf0.name);
      expect(wf0Json.inputFiles[0].forwardTo).to.deep.equal([]);
    });
  });

  describe("running the project after removing a child linked to the parent", ()=>{
    let task2;
    beforeEach(async ()=>{
      //root: wf0 -> task2, wf0.out.txt comes from task0 (task1 is removed)
      await fs.outputFile(path.resolve(projectRootDir, wf0.name, task0.name, scriptName), `${scriptHeader}\necho task0 > out.txt\n`);
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf0.ID, "out.txt");
      await addFileLink(projectRootDir, task1.ID, "out.txt", wf0.ID, "out.txt");
      task2 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 200 });
      await addInputFile(projectRootDir, task2.ID, "in.txt");
      await fs.outputFile(path.resolve(projectRootDir, task2.name, scriptName), `${scriptHeader}\ncat in.txt\n`);
      await updateComponentProperty(projectRootDir, task2.ID, "script", scriptName);
      await addFileLink(projectRootDir, wf0.ID, "out.txt", task2.ID, "in.txt");
      await removeComponent(projectRootDir, task1.ID);
    });
    it("should not leave the removed component in the project", async ()=>{
      const IDs = await componentIDs();
      expect(IDs).not.to.include(task1.ID);
    });
    it("should run to the end and deliver task0's file to task2", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("finished");
      expect(await fs.readFile(path.resolve(projectRootDir, task2.name, "in.txt"), "utf-8")).to.equal("task0\n");
    });
  });

  //projects that were broken before the fix (e.g. the one attached to the issue) must still run
  describe("running a project whose parent already has a removed component in origin", ()=>{
    let task2;
    beforeEach(async ()=>{
      await fs.outputFile(path.resolve(projectRootDir, wf0.name, task0.name, scriptName), `${scriptHeader}\necho task0 > out.txt\n`);
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf0.ID, "out.txt");
      task2 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 200 });
      await addInputFile(projectRootDir, task2.ID, "in.txt");
      await fs.outputFile(path.resolve(projectRootDir, task2.name, scriptName), `${scriptHeader}\ncat in.txt\n`);
      await updateComponentProperty(projectRootDir, task2.ID, "script", scriptName);
      await addFileLink(projectRootDir, wf0.ID, "out.txt", task2.ID, "in.txt");
      //task1 is not used here (it has no link, so removing it does not touch wf0)
      await removeComponent(projectRootDir, task1.ID);
      const wf0Json = await readJson(wf0.name);
      wf0Json.outputFiles[0].origin.push({ srcNode: "ID-of-a-removed-component", srcName: "out.txt" });
      await fs.writeJson(path.resolve(projectRootDir, wf0.name, componentJsonFilename), wf0Json, { spaces: 4 });
    });
    it("should ignore the removed component, run to the end and deliver task0's file to task2", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("finished");
      expect(await fs.readFile(path.resolve(projectRootDir, task2.name, "in.txt"), "utf-8")).to.equal("task0\n");
    });
  });
});
