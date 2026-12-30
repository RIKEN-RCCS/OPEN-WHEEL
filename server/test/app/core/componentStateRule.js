/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//the state of a workflow (and of a stepjob and the instances of loops and PS) is decided from its
//direct children, and the state of the root workflow is the state of the project
import path from "path";
import fs from "fs-extra";
import * as chai from "chai";
const { expect } = chai;

//testee
import {
  decideStateFromChildren,
  getProjectStateFromRoot,
  updateAncestorsState
} from "../../../app/core/componentStateRule.js";

//helper functions
import { componentJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";

const makeComponent = (ID, state, props = {})=>{
  return Object.assign({ ID, type: "task", state, previous: [], next: [], inputFiles: [], outputFiles: [], parent: "p" }, props);
};

describe("deciding the state from the direct children", ()=>{
  describe("#decideStateFromChildren", ()=>{
    it("should be finished if there are no children", ()=>{
      expect(decideStateFromChildren([])).to.equal("finished");
    });
    it("should be finished if all the children are finished", ()=>{
      expect(decideStateFromChildren([makeComponent("a", "finished"), makeComponent("b", "finished")])).to.equal("finished");
    });
    it("should be unknown if a child is unknown, even if another child is failed", ()=>{
      expect(decideStateFromChildren([makeComponent("a", "failed"), makeComponent("b", "unknown"), makeComponent("c", "running")])).to.equal("unknown");
    });
    it("should be failed if a child is failed, even if another child is not finished", ()=>{
      expect(decideStateFromChildren([makeComponent("a", "failed"), makeComponent("b", "not-started", { previous: ["a"] })])).to.equal("failed");
    });

    for (const state of ["not-started", "stage-in", "waiting", "queued", "running", "stage-out"]) {
      it(`should not be finished (running) if a child is ${state}`, ()=>{
        expect(decideStateFromChildren([makeComponent("a", "finished"), makeComponent("b", state)])).to.equal("running");
      });
    }
    it("should not count a disabled child", ()=>{
      expect(decideStateFromChildren([makeComponent("a", "finished"), makeComponent("b", "not-started", { disable: true })])).to.equal("finished");
    });
    it("should not count the children behind a disabled child (control flow and file flow)", ()=>{
      const children = [
        makeComponent("a", "not-started", { disable: true, next: ["b"] }),
        makeComponent("b", "not-started", { previous: ["a"] }),
        makeComponent("c", "not-started", { inputFiles: [{ name: "x", src: [{ srcNode: "b", srcName: "x" }] }] }),
        makeComponent("d", "finished")
      ];
      expect(decideStateFromChildren(children)).to.equal("finished");
    });
    it("should count a child which depends on a disabled child and a child which is run", ()=>{
      const children = [
        makeComponent("a", "not-started", { disable: true }),
        makeComponent("t", "finished"),
        makeComponent("b", "not-started", { previous: ["a", "t"] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should count a not-started child which depends on nothing", ()=>{
      expect(decideStateFromChildren([makeComponent("a", "finished"), makeComponent("b", "not-started")])).to.equal("running");
    });

    for (const type of ["storage", "source"]) {
      it(`should not count a ${type} which has no file to deliver (it is not run)`, ()=>{
        const children = [
          makeComponent("a", "finished"),
          makeComponent("s", "not-started", { type, outputFiles: [{ name: "x", dst: [] }] })
        ];
        expect(decideStateFromChildren(children)).to.equal("finished");
      });
    }
    it("should not count a storage whose JSON has no outputFiles or no dst (it is not run)", ()=>{
      const children = [
        makeComponent("a", "finished"),
        makeComponent("s0", "not-started", { type: "storage", outputFiles: undefined }),
        makeComponent("s1", "not-started", { type: "hpciss", outputFiles: [{ name: "x" }] })
      ];
      expect(decideStateFromChildren(children)).to.equal("finished");
    });
    it("should count a child whose JSON has no previous and no inputFiles as a child which depends on nothing", ()=>{
      const children = [
        makeComponent("a", "finished"),
        makeComponent("b", "not-started", { previous: undefined, inputFiles: undefined })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should not count a child whose JSON has no inputFiles behind a component which is decided not to run", ()=>{
      const children = [
        makeComponent("a", "not-started", { disable: true, next: ["b"] }),
        makeComponent("b", "not-started", { previous: ["a"], inputFiles: undefined }),
        makeComponent("c", "finished")
      ];
      expect(decideStateFromChildren(children)).to.equal("finished");
    });
    it("should count a storage which has a file to deliver", ()=>{
      const children = [
        makeComponent("s", "not-started", { type: "storage", outputFiles: [{ name: "x", dst: [{ dstNode: "a", dstName: "x" }] }] }),
        makeComponent("a", "not-started", { inputFiles: [{ name: "x", src: [{ srcNode: "s", srcName: "x" }] }] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should not count a component on the side of an if which was not chosen even if a finished component delivers a file to it", ()=>{
      const children = [
        makeComponent("t", "finished"),
        makeComponent("if0", "finished", { type: "if", conditionResult: true, next: ["a"], else: ["b"] }),
        makeComponent("a", "finished", { previous: ["if0"] }),
        makeComponent("b", "not-started", { previous: ["if0"], inputFiles: [{ name: "x", src: [{ srcNode: "t", srcName: "x" }] }] })
      ];
      expect(decideStateFromChildren(children)).to.equal("finished");
    });

    for (const type of ["viewer", "storage"]) {
      it(`should count a ${type} on the side of an if which was not chosen if a finished component delivers a file to it`, ()=>{
        const children = [
          makeComponent("t", "finished"),
          makeComponent("if0", "finished", { type: "if", conditionResult: true, next: ["a"], else: ["v"] }),
          makeComponent("a", "finished", { previous: ["if0"] }),
          makeComponent("v", "not-started", { type, previous: ["if0"], inputFiles: [{ name: "x", src: [{ srcNode: "t", srcName: "x" }] }] })
        ];
        expect(decideStateFromChildren(children)).to.equal("running");
      });
    }
    it("should count a component whose JSON has no previous and which gets a file from a finished component", ()=>{
      const children = [
        makeComponent("t", "finished"),
        makeComponent("b", "not-started", { previous: undefined, inputFiles: [{ name: "x", src: [{ srcNode: "t", srcName: "x" }] }] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should count a component which gets a file from a component which is not finished", ()=>{
      const children = [
        makeComponent("t", "running"),
        makeComponent("b", "not-started", { inputFiles: [{ name: "x", src: [{ srcNode: "t", srcName: "x" }] }] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should not count the side of an if which was not chosen and the children behind it", ()=>{
      const children = [
        makeComponent("if0", "finished", { type: "if", conditionResult: false, next: ["a"], else: ["b"] }),
        makeComponent("a", "not-started", { previous: ["if0"], next: ["c"] }),
        makeComponent("c", "not-started", { previous: ["a"] }),
        makeComponent("d", "not-started", { inputFiles: [{ name: "x", src: [{ srcNode: "c", srcName: "x" }] }] }),
        makeComponent("b", "finished", { previous: ["if0"] })
      ];
      expect(decideStateFromChildren(children)).to.equal("finished");
    });
    it("should count the chosen side of an if", ()=>{
      const children = [
        makeComponent("if0", "finished", { type: "if", conditionResult: true, next: ["a"], else: ["b"] }),
        makeComponent("a", "not-started", { previous: ["if0"] }),
        makeComponent("b", "not-started", { previous: ["if0"] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should count a component joined from the side which was not chosen and a component which is run", ()=>{
      const children = [
        makeComponent("if0", "finished", { type: "if", conditionResult: true, next: ["a"], else: ["b"] }),
        makeComponent("a", "finished", { previous: ["if0"] }),
        makeComponent("b", "not-started", { previous: ["if0"] }),
        makeComponent("c", "not-started", { previous: ["a", "b"] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });
    it("should count both sides of a finished if which did not record the side it went to", ()=>{
      const children = [
        makeComponent("if0", "finished", { type: "if", next: ["a"], else: ["b"] }),
        makeComponent("a", "finished", { previous: ["if0"] }),
        makeComponent("b", "not-started", { previous: ["if0"] })
      ];
      expect(decideStateFromChildren(children)).to.equal("running");
    });

    for (const type of ["break", "continue"]) {
      it(`should not count the not-started children in a trip where ${type} was met`, ()=>{
        const children = [
          makeComponent("j", "finished", { type, conditionResult: true, next: ["a"] }),
          makeComponent("a", "not-started", { previous: ["j"] }),
          makeComponent("b", "not-started"),
          makeComponent("c", "finished")
        ];
        expect(decideStateFromChildren(children)).to.equal("finished");
      });
      it(`should count the not-started children in a trip where ${type} was not met`, ()=>{
        const children = [
          makeComponent("j", "finished", { type, conditionResult: false, next: ["a"] }),
          makeComponent("a", "not-started", { previous: ["j"] })
        ];
        expect(decideStateFromChildren(children)).to.equal("running");
      });
      it(`should count a failed child in a trip where ${type} was met`, ()=>{
        const children = [
          makeComponent("j", "finished", { type, conditionResult: true }),
          makeComponent("a", "failed")
        ];
        expect(decideStateFromChildren(children)).to.equal("failed");
      });
    }
  });
  describe("#getProjectStateFromRoot", ()=>{
    for (const state of ["finished", "failed", "unknown"]) {
      it(`should be ${state} if the root workflow is ${state}`, ()=>{
        expect(getProjectStateFromRoot(state)).to.equal(state);
      });
    }
    for (const state of ["running", "not-started"]) {
      it(`should be stopped if the root workflow is ${state}`, ()=>{
        expect(getProjectStateFromRoot(state)).to.equal("stopped");
      });
    }
  });
  describe("#updateAncestorsState", ()=>{
    const testDirRoot = "WHEEL_TEST_TMP";
    const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");
    const writeState = async (dir, state, props = {})=>{
      const filename = path.resolve(dir, componentJsonFilename);
      const json = await fs.readJson(filename);
      await fs.writeJson(filename, Object.assign(json, { state }, props), { spaces: 4 });
    };
    const readState = async (dir)=>{
      return (await fs.readJson(path.resolve(dir, componentJsonFilename))).state;
    };
    beforeEach(async ()=>{
      await fs.remove(testDirRoot);
      await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    });
    after(async ()=>{
      if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
        await fs.remove(testDirRoot);
      }
    });
    it("should write the workflows from the bottom to the root", async ()=>{
      const wf0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      const wf0Dir = path.resolve(projectRootDir, wf0.name);
      const wf1 = await createNewComponent(projectRootDir, wf0Dir, "workflow", { x: 10, y: 10 });
      const wf1Dir = path.resolve(wf0Dir, wf1.name);
      const task0 = await createNewComponent(projectRootDir, wf1Dir, "task", { x: 10, y: 10 });
      const task0Dir = path.resolve(wf1Dir, task0.name);
      await writeState(projectRootDir, "running");
      await writeState(wf0Dir, "running");
      await writeState(wf1Dir, "running");
      await writeState(task0Dir, "finished");
      expect(await updateAncestorsState(projectRootDir, task0Dir)).to.equal("finished");
      expect(await readState(wf1Dir)).to.equal("finished");
      expect(await readState(wf0Dir)).to.equal("finished");
      expect(await readState(projectRootDir)).to.equal("finished");
    });
    it("should write failed to the ancestors of a failed task", async ()=>{
      const wf0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      const wf0Dir = path.resolve(projectRootDir, wf0.name);
      const task0 = await createNewComponent(projectRootDir, wf0Dir, "task", { x: 10, y: 10 });
      const task0Dir = path.resolve(wf0Dir, task0.name);
      await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await writeState(wf0Dir, "running");
      await writeState(task0Dir, "failed");
      expect(await updateAncestorsState(projectRootDir, task0Dir)).to.equal("failed");
      expect(await readState(wf0Dir)).to.equal("failed");
    });
    it("should write nothing for a directory outside of the project", async ()=>{
      const outside = path.resolve(testDirRoot, "outside", "task0");
      await fs.ensureDir(outside);
      await writeState(projectRootDir, "running");
      expect(await updateAncestorsState(projectRootDir, outside)).to.equal(undefined);
      expect(await readState(projectRootDir)).to.equal("running");
    });
    it("should write the instance of a loop but not the loop itself", async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      const for0Dir = path.resolve(projectRootDir, for0.name);
      const task0 = await createNewComponent(projectRootDir, for0Dir, "task", { x: 10, y: 10 });
      await writeState(for0Dir, "running");
      const instanceDir = path.resolve(projectRootDir, `${for0.name}_0`);
      await fs.copy(for0Dir, instanceDir);
      await writeState(instanceDir, "running", { name: `${for0.name}_0`, subComponent: true });
      await writeState(path.resolve(instanceDir, task0.name), "finished");
      expect(await updateAncestorsState(projectRootDir, path.resolve(instanceDir, task0.name))).to.equal("running");
      expect(await readState(instanceDir)).to.equal("finished");
      expect(await readState(for0Dir)).to.equal("running");
      expect(await readState(projectRootDir)).to.equal("running");
    });
  });
});
