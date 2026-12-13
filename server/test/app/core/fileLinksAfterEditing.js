/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//reproduction tests for the file links after editing a workflow, with the real project files
//(no stubs), one editing operation per test.
//aicshud/WHEEL#1050: IDs of components that are no longer there (or duplicated entries) are left
//in the parent's outputFiles[].origin and inputFiles[].forwardTo, and the project can not run.
//aicshud/WHEEL#1077, aicshud/WHEEL#1078: links after cut and paste, copy and paste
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
import { addLink, addFileLink } from "../../../app/core/componentLinks.js";
import { eventEmitters } from "../../../app/core/global.js";
import { scriptName, scriptHeader } from "../../testScript.js";

//testee
import Dispatcher from "../../../app/core/dispatcher.js";

const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

const readJson = (...dirs)=>{
  return fs.readJson(path.resolve(projectRootDir, ...dirs, componentJsonFilename));
};
const TYPES = [["copy", 1078], ["cut", 1077]];
const componentIDs = async ()=>{
  const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
  return Object.keys(projectJson.componentPath);
};

describe("file links after editing", function () {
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

  describe("removing a component (aicshud/WHEEL#1050)", ()=>{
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

  describe("adding the same file link twice (aicshud/WHEEL#1050)", ()=>{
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

  describe("moving (cut and paste) a component out of the parent (aicshud/WHEEL#1050)", ()=>{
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

  describe("running the project after removing a child linked to the parent (aicshud/WHEEL#1050)", ()=>{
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
  describe("running a project whose parent already has a removed component in origin (aicshud/WHEEL#1050)", ()=>{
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

  //spec of paste (copy and cut): every link that the pasted component has directly is removed,
  //the file links between the pasted component and its children are removed, and the links
  //that are complete among the children are kept
  describe("pasting a component that has links", ()=>{
    let before0;
    let after0;
    let wf1;
    let wf2;
    let task3;
    beforeEach(async ()=>{
      //root: before0 -> wf0 -> after0, wf1 is the paste target of cut
      //wf0: in.txt -> task0, task0.out.txt -> task1.in.txt, task1 -> out.txt
      //wf0 > wf2 > task3: wf0.in.txt -> wf2.in.txt -> task3.in.txt, task3.out.txt -> wf2.out.txt -> wf0.out.txt
      //task0.out.txt -> wf2.in2.txt -> task3.in2.txt (closed in wf0)
      before0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 300 });
      after0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 400 });
      wf1 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 500 });
      await addOutputFile(projectRootDir, before0.ID, "out.txt");
      await addInputFile(projectRootDir, after0.ID, "in.txt");
      await addLink(projectRootDir, before0.ID, wf0.ID);
      await addLink(projectRootDir, wf0.ID, after0.ID);
      await addFileLink(projectRootDir, before0.ID, "out.txt", wf0.ID, "in.txt");
      await addFileLink(projectRootDir, wf0.ID, "out.txt", after0.ID, "in.txt");
      await addFileLink(projectRootDir, wf0.ID, "in.txt", task0.ID, "in.txt");
      await addFileLink(projectRootDir, task0.ID, "out.txt", task1.ID, "in.txt");
      await addFileLink(projectRootDir, task1.ID, "out.txt", wf0.ID, "out.txt");
      wf2 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf0.name), "workflow", { x: 10, y: 200 });
      task3 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf0.name, wf2.name), "task", { x: 10, y: 10 });

      for (const component of [wf2, task3]) {
        await addInputFile(projectRootDir, component.ID, "in.txt");
        await addInputFile(projectRootDir, component.ID, "in2.txt");
        await addOutputFile(projectRootDir, component.ID, "out.txt");
      }
      await addFileLink(projectRootDir, wf0.ID, "in.txt", wf2.ID, "in.txt");
      await addFileLink(projectRootDir, wf2.ID, "in.txt", task3.ID, "in.txt");
      await addFileLink(projectRootDir, task3.ID, "out.txt", wf2.ID, "out.txt");
      await addFileLink(projectRootDir, wf2.ID, "out.txt", wf0.ID, "out.txt");
      await addFileLink(projectRootDir, task0.ID, "out.txt", wf2.ID, "in2.txt");
      await addFileLink(projectRootDir, wf2.ID, "in2.txt", task3.ID, "in2.txt");
    });

    for (const [type, issue] of TYPES) {
      describe(`${type} (aicshud/WHEEL#${issue})`, ()=>{
        let pasted;
        let pastedDir;
        beforeEach(async ()=>{
          const target = type === "cut" ? wf1 : rootWF;
          pasted = await pasteComponent(projectRootDir, { type, ID: wf0.ID }, target.ID, { x: 200, y: 200 });
          pastedDir = type === "cut" ? [wf1.name, pasted.name] : [pasted.name];
        });
        it("should remove the links that the pasted component has directly", async ()=>{
          const pastedJson = await readJson(...pastedDir);
          expect(pastedJson.previous).to.deep.equal([]);
          expect(pastedJson.next).to.deep.equal([]);
          expect(pastedJson.inputFiles[0].src).to.deep.equal([]);
          expect(pastedJson.outputFiles[0].dst).to.deep.equal([]);
        });
        it("should remove the file links between the pasted component and its children", async ()=>{
          const pastedJson = await readJson(...pastedDir);
          expect(pastedJson.inputFiles[0].forwardTo || []).to.deep.equal([]);
          expect(pastedJson.outputFiles[0].origin || []).to.deep.equal([]);
          const task0Json = await readJson(...pastedDir, task0.name);
          const task1Json = await readJson(...pastedDir, task1.name);
          expect(task0Json.inputFiles[0].src).to.deep.equal([]);
          expect(task1Json.outputFiles[0].dst).to.deep.equal([]);
        });
        it("should remove the file links that can be followed from the pasted component down to the leaf", async ()=>{
          const pastedJson = await readJson(...pastedDir);
          const wf2Json = await readJson(...pastedDir, wf2.name);
          const task3Json = await readJson(...pastedDir, wf2.name, task3.name);
          expect(pastedJson.outputFiles[0].origin || []).to.deep.equal([]);
          expect(wf2Json.inputFiles[0].src).to.deep.equal([]);
          expect(wf2Json.inputFiles[0].forwardTo || []).to.deep.equal([]);
          expect(task3Json.inputFiles[0].src).to.deep.equal([]);
          expect(task3Json.outputFiles[0].dst).to.deep.equal([]);
          expect(wf2Json.outputFiles[0].origin || []).to.deep.equal([]);
          expect(wf2Json.outputFiles[0].dst).to.deep.equal([]);
        });
        it("should keep the file links that are closed in the pasted component", async ()=>{
          const task0Json = await readJson(...pastedDir, task0.name);
          const task1Json = await readJson(...pastedDir, task1.name);
          const wf2Json = await readJson(...pastedDir, wf2.name);
          const task3Json = await readJson(...pastedDir, wf2.name, task3.name);
          expect(task0Json.outputFiles[0].dst).to.deep.equal([
            { dstNode: task1Json.ID, dstName: "in.txt", forceCopy: false },
            { dstNode: wf2Json.ID, dstName: "in2.txt", forceCopy: false }
          ]);
          expect(task1Json.inputFiles[0].src).to.deep.equal([{ srcNode: task0Json.ID, srcName: "out.txt" }]);
          expect(wf2Json.inputFiles[1].src).to.deep.equal([{ srcNode: task0Json.ID, srcName: "out.txt" }]);
          expect(wf2Json.inputFiles[1].forwardTo).to.deep.equal([{ dstNode: task3Json.ID, dstName: "in2.txt" }]);
          expect(task3Json.inputFiles[1].src).to.deep.equal([{ srcNode: wf2Json.ID, srcName: "in2.txt" }]);
        });
        it("should not leave the pasted component in the links of the components outside", async ()=>{
          const before0Json = await readJson(before0.name);
          const after0Json = await readJson(after0.name);
          expect(before0Json.next).not.to.include(pasted.ID);
          expect(before0Json.outputFiles[0].dst.map((e)=>{
            return e.dstNode;
          })).not.to.include(pasted.ID);
          expect(after0Json.previous).not.to.include(pasted.ID);
          expect(after0Json.inputFiles[0].src.map((e)=>{
            return e.srcNode;
          })).not.to.include(pasted.ID);
        });
      });
    }
    //file links shared by the components reached from the pasted component and by the ones
    //closed in it are decided by the name of the file: only the files from the pasted component
    //are removed (by the spec)
    describe("links shared with the components closed in the pasted component", ()=>{
      let wf4;
      let task5;
      beforeEach(async ()=>{
        //wf0 > wf4 > task5
        //wf0.in.txt, task0.out.txt -> wf4.x -> task5.x                    (shared input)
        //wf0.in.txt, wf0.in4.txt -> wf4.y -> task5.y                      (from wf0 only)
        //task5.z -> wf4.z -> wf0.out.txt, task1.in2.txt                   (shared output)
        await addInputFile(projectRootDir, wf0.ID, "in4.txt");
        await addInputFile(projectRootDir, task1.ID, "in2.txt");
        wf4 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf0.name), "workflow", { x: 10, y: 300 });
        task5 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf0.name, wf4.name), "task", { x: 10, y: 10 });

        for (const component of [wf4, task5]) {
          await addInputFile(projectRootDir, component.ID, "x");
          await addInputFile(projectRootDir, component.ID, "y");
          await addOutputFile(projectRootDir, component.ID, "z");
        }
        await addFileLink(projectRootDir, wf0.ID, "in.txt", wf4.ID, "x");
        await addFileLink(projectRootDir, task0.ID, "out.txt", wf4.ID, "x");
        await addFileLink(projectRootDir, wf4.ID, "x", task5.ID, "x");
        await addFileLink(projectRootDir, wf0.ID, "in.txt", wf4.ID, "y");
        await addFileLink(projectRootDir, wf0.ID, "in4.txt", wf4.ID, "y");
        await addFileLink(projectRootDir, wf4.ID, "y", task5.ID, "y");
        await addFileLink(projectRootDir, task5.ID, "z", wf4.ID, "z");
        await addFileLink(projectRootDir, wf4.ID, "z", wf0.ID, "out.txt");
        await addFileLink(projectRootDir, wf4.ID, "z", task1.ID, "in2.txt");
      });

      for (const [type, issue] of TYPES) {
        describe(`${type} (aicshud/WHEEL#${issue})`, ()=>{
          let dir;
          beforeEach(async ()=>{
            const target = type === "cut" ? wf1 : rootWF;
            const pasted = await pasteComponent(projectRootDir, { type, ID: wf0.ID }, target.ID, { x: 200, y: 200 });
            dir = type === "cut" ? [wf1.name, pasted.name] : [pasted.name];
          });
          it("should keep the forward of an input file that still has a source in the pasted component", async ()=>{
            const task0Json = await readJson(...dir, task0.name);
            const wf4Json = await readJson(...dir, wf4.name);
            const task5Json = await readJson(...dir, wf4.name, task5.name);
            expect(wf4Json.inputFiles[0].src).to.deep.equal([{ srcNode: task0Json.ID, srcName: "out.txt" }]);
            expect(wf4Json.inputFiles[0].forwardTo).to.deep.equal([{ dstNode: task5Json.ID, dstName: "x" }]);
            expect(task5Json.inputFiles[0].src).to.deep.equal([{ srcNode: wf4Json.ID, srcName: "x" }]);
          });
          it("should remove the forward of an input file whose sources were all from the pasted component", async ()=>{
            const wf4Json = await readJson(...dir, wf4.name);
            const task5Json = await readJson(...dir, wf4.name, task5.name);
            expect(wf4Json.inputFiles[1].src).to.deep.equal([]);
            expect(wf4Json.inputFiles[1].forwardTo || []).to.deep.equal([]);
            expect(task5Json.inputFiles[1].src).to.deep.equal([]);
          });
          it("should keep the origin of an output file that still has a destination in the pasted component", async ()=>{
            const task1Json = await readJson(...dir, task1.name);
            const wf4Json = await readJson(...dir, wf4.name);
            const task5Json = await readJson(...dir, wf4.name, task5.name);
            expect(wf4Json.outputFiles[0].dst).to.deep.equal([{ dstNode: task1Json.ID, dstName: "in2.txt", forceCopy: false }]);
            expect(wf4Json.outputFiles[0].origin).to.deep.equal([{ srcNode: task5Json.ID, srcName: "z" }]);
            expect(task5Json.outputFiles[0].dst).to.deep.equal([{ dstNode: wf4Json.ID, dstName: "z", forceCopy: false }]);
          });
        });
      }
    });
    describe("copy does not change the original (aicshud/WHEEL#1078)", ()=>{
      it("should keep all links of the original components", async ()=>{
        const dirs = [[wf0.name], [wf0.name, task0.name], [wf0.name, task1.name], [wf0.name, wf2.name], [wf0.name, wf2.name, task3.name]];
        const before = await Promise.all(dirs.map((dir)=>{
          return readJson(...dir);
        }));
        await pasteComponent(projectRootDir, { type: "copy", ID: wf0.ID }, rootWF.ID, { x: 200, y: 200 });
        const after = await Promise.all(dirs.map((dir)=>{
          return readJson(...dir);
        }));
        expect(after).to.deep.equal(before);
      });
    });
  });
});
