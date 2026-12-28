/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import fs from "fs-extra";
//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";
//test data
const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");
//testee
import { onCleanComponent, _internal as projectControllerInternal } from "../../../app/handlers/projectController.js";
import { onRemoveNode } from "../../../app/handlers/workflowEditor.js";
//helper functions
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addInputFile, addOutputFile } from "../../../app/core/componentFiles.js";
import { addLink, addFileLink } from "../../../app/core/componentLinks.js";
import { gitAdd, gitCommit } from "../../../app/core/gitOperator2.js";
import { updateComponentProperty } from "../../testUtil.js";

//clean and remove a component with real files and git (replaces the clean-component and component-delete tests of the removed Cypress E2E)
describe("clean and remove a component (integration)", function () {
  this.timeout(20000);
  let rootWF;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    rootWF = await fs.readJson(path.resolve(projectRootDir, componentJsonFilename));
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  /**
   * save the project as the save button does
   */
  async function save() {
    await gitAdd(projectRootDir, "./");
    await gitCommit(projectRootDir, "save");
  }

  /**
   * read component json in a directory
   * @param {string} name - name of the component
   * @returns {Promise<object>} component json
   */
  function readComponent(name) {
    return fs.readJson(path.resolve(projectRootDir, name, componentJsonFilename));
  }

  describe("remove", ()=>{
    /**
     * call onRemoveNode and wait for its end
     * @param {string} ID - component to remove
     * @returns {Promise<any>} what is given to the callback
     */
    async function remove(ID) {
      //the handler resolves after the whole operation (including sending the results) is done
      let answer;
      await onRemoveNode(projectRootDir, ID, rootWF.ID, (rt)=>{
        answer = rt;
      });
      return answer;
    }
    it("removes the directory of the component, its entry of the project, and the links from other components", async ()=>{
      const prev = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      const target = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      const next = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await addLink(projectRootDir, prev.ID, target.ID);
      await addLink(projectRootDir, target.ID, next.ID);
      await addOutputFile(projectRootDir, target.ID, "out");
      await addInputFile(projectRootDir, next.ID, "in");
      await addFileLink(projectRootDir, target.ID, "out", next.ID, "in");
      await fs.outputFile(path.resolve(projectRootDir, target.name, "result.txt"), "result");

      expect(await remove(target.ID)).to.equal(true);

      expect(await fs.pathExists(path.resolve(projectRootDir, target.name))).to.be.false;
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      expect(projectJson.componentPath).not.to.have.property(target.ID);
      expect((await readComponent(prev.name)).next).to.deep.equal([]);
      const nextJson = await readComponent(next.name);
      expect(nextJson.previous).to.deep.equal([]);
      expect(nextJson.inputFiles).to.have.lengthOf(1);
      expect(nextJson.inputFiles[0]).to.include({ name: "in" });
      expect(nextJson.inputFiles[0].src).to.deep.equal([]);
    });
    it("removes the descendants of a container component", async ()=>{
      const wf = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      const child = await createNewComponent(projectRootDir, path.resolve(projectRootDir, wf.name), "task", { x: 10, y: 10 });
      await remove(wf.ID);
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      expect(projectJson.componentPath).not.to.have.any.keys(wf.ID, child.ID);
      expect(await fs.pathExists(path.resolve(projectRootDir, wf.name))).to.be.false;
    });
  });

  describe("clean", ()=>{
    beforeEach(()=>{
      //sendTaskStateList returns before it finishes walking the project directory (klaw), and the walk
      //fails when the next test removes the directory. It only notifies the clients, so it is replaced here.
      sinon.stub(projectControllerInternal, "sendTaskStateList").resolves();
    });
    afterEach(()=>{
      sinon.restore();
    });
    it("restores the saved properties and removes the files made after the save", async ()=>{
      const target = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, target.ID, "description", "saved");
      await save();
      await updateComponentProperty(projectRootDir, target.ID, "description", "changed");
      await fs.outputFile(path.resolve(projectRootDir, target.name, "_clean_test_marker.txt"), "made by a run");

      await onCleanComponent("client-1", projectRootDir, target.ID);

      expect((await readComponent(target.name)).description).to.equal("saved");
      expect(await fs.pathExists(path.resolve(projectRootDir, target.name, "_clean_test_marker.txt"))).to.be.false;
    });
    it("removes a component that has not been saved yet", async ()=>{
      await save();
      const target = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });

      await onCleanComponent("client-1", projectRootDir, target.ID);

      expect(await fs.pathExists(path.resolve(projectRootDir, target.name))).to.be.false;
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      expect(projectJson.componentPath).not.to.have.property(target.ID);
    });
    it("does not touch the other components", async ()=>{
      const target = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      const other = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await save();
      await fs.outputFile(path.resolve(projectRootDir, other.name, "keep.txt"), "keep");
      await fs.outputFile(path.resolve(projectRootDir, target.name, "remove.txt"), "remove");

      await onCleanComponent("client-1", projectRootDir, target.ID);

      expect(await fs.pathExists(path.resolve(projectRootDir, other.name, "keep.txt"))).to.be.true;
      expect(await fs.pathExists(path.resolve(projectRootDir, target.name, "remove.txt"))).to.be.false;
    });
  });
});
