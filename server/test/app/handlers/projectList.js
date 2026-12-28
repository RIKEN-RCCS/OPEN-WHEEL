/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import path from "path";
import fs from "fs-extra";

//testee
import { onRemoveProjects, onGetProjectList } from "../../../app/handlers/projectList.js";

//helper functions
import { createNewProject } from "../../../app/core/projectOperations.js";
import { onSaveFile, flushPendingSaves } from "../../../app/handlers/rapid.js";
import { projectList } from "../../../app/db/db.js";
import { setProjectState } from "../../../app/core/projectJsonFileOperator.js";

describe("projectList handler UT", ()=>{
  const testDirRoot = "WHEEL_TEST_TMP_PROJECTLIST";
  const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

  beforeEach(async ()=>{
    //entries left by other tests whose directories are already removed make onRemoveProjects slow,
    //because sending the project list retries reading each of them
    for (const entry of projectList.getAll()) {
      if (!await fs.pathExists(entry.path)) {
        await projectList.remove(entry.id);
      }
    }
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    await projectList.unshift({ path: projectRootDir });
  });
  afterEach(async ()=>{
    //do not leave a debounced save behind for the next test
    await flushPendingSaves(projectRootDir);
    const entry = projectList.query("path", projectRootDir);
    if (entry) {
      await projectList.remove(entry.id);
    }
  });
  after(async ()=>{
    await fs.remove(testDirRoot);
  });

  describe("#onGetProjectList", ()=>{
    it("should remove a project whose directory does not exist any more from the list", async function () {
      //reading the missing project is retried before it is given up
      this.timeout(30000);
      const missing = path.resolve(testDirRoot, "removedProject.wheel");
      await projectList.unshift({ path: missing });
      let result;
      await onGetProjectList({}, (rt)=>{
        result = rt;
      });
      expect(result.map((e)=>{
        return e.path;
      })).to.include(projectRootDir).and.not.include(missing);
      expect(projectList.query("path", missing)).to.be.undefined;
    });
  });

  describe("#onRemoveProjects", ()=>{
    //a running project must be stopped before it is removed (it could be removed without a warning)
    for (const state of ["running", "preparing"]) {
      it(`should not remove a ${state} project`, async ()=>{
        await setProjectState(projectRootDir, state, true);
        const { id } = projectList.query("path", projectRootDir);
        const results = [];
        await onRemoveProjects({ emit: ()=>{} }, [id], (rt)=>{
          results.push(rt);
        });
        expect(results).to.deep.equal([false]);
        expect(await fs.pathExists(projectRootDir)).to.be.true;
        expect(projectList.query("path", projectRootDir)).to.not.be.undefined;
      });
    }
    //a save from the text editor which is still pending (debounced) when the
    //project is removed was written 10 seconds later and failed with ENOENT
    it("should discard the pending text-editor saves of the removed project", async ()=>{
      const saveResults = [];
      onSaveFile(projectRootDir, "edited.txt", projectRootDir, "edited\n", (rt)=>{
        saveResults.push(rt);
      });
      const { id } = projectList.query("path", projectRootDir);
      const results = [];
      await onRemoveProjects({ emit: ()=>{} }, [id], (rt)=>{
        results.push(rt);
      });
      expect(results).to.deep.equal([true]);
      expect(await fs.pathExists(projectRootDir)).to.be.false;
      //the pending save is already settled (not waiting for its timer), and not by writing the file
      expect(saveResults).to.have.lengthOf(1);
      expect(saveResults[0]).to.be.instanceOf(Error);
      expect(saveResults[0].code).to.not.equal("ENOENT");
      expect(await fs.pathExists(projectRootDir)).to.be.false;
    });
  });
});
