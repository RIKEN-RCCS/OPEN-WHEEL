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
import { onSaveFile, flushPendingSaves } from "../../../app/handlers/rapid.js";

//helper functions
import { createNewProject } from "../../../app/core/projectOperations.js";

//saves from the text editor are written 10 seconds after the last edit (debounce)
describe("rapid handler UT", ()=>{
  const testDirRoot = "WHEEL_TEST_TMP_RAPID";
  const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    //a saved file is added to the git repository of the project
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
  });
  afterEach(async ()=>{
    await flushPendingSaves(projectRootDir);
  });
  after(async ()=>{
    await fs.remove(testDirRoot);
  });

  describe("#onSaveFile", ()=>{
    it("should write only the last content of the edits made one after another, and answer every edit", async ()=>{
      const results = [];
      await onSaveFile(projectRootDir, "edited.txt", projectRootDir, "first\n", (rt)=>{
        results.push(rt);
      });
      await onSaveFile(projectRootDir, "edited.txt", projectRootDir, "second\n", (rt)=>{
        results.push(rt);
      });
      await flushPendingSaves(projectRootDir);
      expect(await fs.readFile(path.join(projectRootDir, "edited.txt"), "utf8")).to.equal("second\n");
      expect(results).to.deep.equal([true, true]);
    });
    it("should answer the error when the file can not be written", async ()=>{
      //the directory of the file is a regular file
      await fs.outputFile(path.join(projectRootDir, "notDir"), "file");
      const results = [];
      await onSaveFile(projectRootDir, "edited.txt", path.join(projectRootDir, "notDir"), "content\n", (rt)=>{
        results.push(rt);
      });
      await flushPendingSaves(projectRootDir);
      expect(results).to.have.lengthOf(1);
      expect(results[0]).to.be.instanceOf(Error);
    });
  });
});
