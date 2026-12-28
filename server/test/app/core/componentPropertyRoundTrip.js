/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//T1 replacement of the Cypress tests in test/cypress/e2e/components/*.cy.js that check
//what is saved from the property panel (name-validation and the server part of prop-reflect;
//the Cypress tests were removed). Real files, no stubs.
import path from "path";
import fs from "fs-extra";
import { componentJsonFilename } from "../../../app/db/db.js";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import chaiAsPromised from "chai-as-promised";
chai.use(chaiAsPromised);
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addInputFile, addOutputFile, removeInputFile, removeOutputFile } from "../../../app/core/componentFiles.js";
import { addFileLink } from "../../../app/core/componentLinks.js";

//testee
import updateComponent from "../../../app/core/updateComponent.js";

const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");

//the 15 component types of test/cypress/e2e/components
const allTypes = ["task", "workflow", "PS", "if", "for", "while", "foreach", "storage", "source", "viewer",
  "stepjob", "stepjobTask", "bulkjobTask", "hpciss", "hpcisstar"];

//type specific properties which are entered in the property panel
const typeSpecificValues = {
  task: { script: "run.sh", host: "remote1", useJobScheduler: true, queue: "q1", submitOption: "-l foo", include: ["*.dat"], exclude: ["tmp"], retry: 3, ignoreFailure: true, checker: "check.js", sourceScript: "env.sh", cleanupFlag: 0 },
  workflow: { cleanupFlag: 1 },
  PS: { parameterFile: "params.json", forceOverwrite: true, deleteLoopInstance: true },
  if: { condition: "cond.sh" },
  for: { start: 1, end: 10, step: 2, keep: 3 },
  while: { condition: "WHEEL.loopIndex < 3", keep: 1 },
  foreach: { indexList: ["a", "b", "c"], keep: 2 },
  storage: { host: "remote1", storagePath: "/data/store" },
  source: { uploadOnDemand: false },
  //viewer has no type specific property other than inputFiles, so only description is checked
  viewer: {},
  stepjob: { host: "remote1", queue: "q1", submitOption: "-l bar" },
  stepjobTask: { script: "step.sh", useDependency: true, dependencyForm: "sd=ec==0" },
  bulkjobTask: { script: "bulk.sh", usePSSettingFile: false, startBulkNumber: 1, endBulkNumber: 5, manualFinishCondition: true, condition: "check.sh" },
  hpciss: { host: "hpci1", storagePath: "/gfarm/foo" },
  hpcisstar: { host: "hpci1", storagePath: "/gfarm/bar" }
};

/**
 * read component.json from the component directory
 * @param {string} name - component name (= directory name)
 * @returns {object} - component JSON on disk
 */
async function readFromDisk(name) {
  return fs.readJson(path.join(projectRootDir, name, componentJsonFilename));
}

/**
 * get name of input or output file entry
 * @param {object} e - entry of inputFiles or outputFiles
 * @returns {string} - name
 */
function getName(e) {
  return e.name;
}

/**
 * make predicate which matches the entry with specified name
 * @param {string} name - name of the entry
 * @returns {(e: object)=>boolean} - predicate for Array.prototype.find
 */
function nameIs(name) {
  return (e)=>{
    return e.name === name;
  };
}

describe("component property round trip with real files", function () {
  this.timeout(10000);
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("name with a character which can not be used is not saved", ()=>{
    allTypes.forEach((type)=>{
      it(`should keep the name and the directory of ${type} component`, async ()=>{
        const component = await createNewComponent(projectRootDir, projectRootDir, type, { x: 0, y: 0 });
        const originalName = component.name;
        const updated = structuredClone(component);
        updated.name = `Test*${type}`;
        updated.description = "changed";
        await updateComponent.updateComponent(projectRootDir, component.ID, updated);

        expect(await fs.pathExists(path.join(projectRootDir, originalName))).to.be.true;
        expect(await fs.pathExists(path.join(projectRootDir, updated.name))).to.be.false;
        const fromDisk = await readFromDisk(originalName);
        expect(fromDisk.name).to.equal(originalName);
        //other properties in the same update are still saved
        expect(fromDisk.description).to.equal("changed");
      });
    });
    it("should save a name which consists of usable characters and rename the directory", async ()=>{
      const component = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
      const updated = structuredClone(component);
      updated.name = "-Test_Task";
      await updateComponent.updateComponent(projectRootDir, component.ID, updated);
      expect(await fs.pathExists(path.join(projectRootDir, component.name))).to.be.false;
      const fromDisk = await readFromDisk("-Test_Task");
      expect(fromDisk.name).to.equal("-Test_Task");
      expect(fromDisk.ID).to.equal(component.ID);
    });
  });

  describe("type specific properties are saved and read back", ()=>{
    allTypes.forEach((type)=>{
      it(`should save the properties of ${type} component`, async ()=>{
        const component = await createNewComponent(projectRootDir, projectRootDir, type, { x: 0, y: 0 });
        const updated = { ...structuredClone(component), ...typeSpecificValues[type], description: `description of ${type}` };
        await updateComponent.updateComponent(projectRootDir, component.ID, updated);
        const fromDisk = await readFromDisk(component.name);
        expect(fromDisk).to.include({ description: `description of ${type}` });

        for (const [key, value] of Object.entries(typeSpecificValues[type])) {
          expect(fromDisk[key], key).to.deep.equal(value);
        }
      });
    });
  });

  describe("removing input and output files", ()=>{
    let src;
    let dst;
    beforeEach(async ()=>{
      src = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
      dst = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
      await addOutputFile(projectRootDir, src.ID, "out.dat");
      await addOutputFile(projectRootDir, src.ID, "keep.dat");
      await addInputFile(projectRootDir, dst.ID, "in.dat");
      await addInputFile(projectRootDir, dst.ID, "keepIn.dat");
      await addFileLink(projectRootDir, src.ID, "out.dat", dst.ID, "in.dat");
      await addFileLink(projectRootDir, src.ID, "keep.dat", dst.ID, "keepIn.dat");
    });
    it("should remove the output file and the link on the other side", async ()=>{
      await removeOutputFile(projectRootDir, src.ID, "out.dat");
      const srcFromDisk = await readFromDisk(src.name);
      const dstFromDisk = await readFromDisk(dst.name);
      expect(srcFromDisk.outputFiles.map(getName)).to.deep.equal(["keep.dat"]);
      expect(dstFromDisk.inputFiles.find(nameIs("in.dat")).src).to.deep.equal([]);
      expect(dstFromDisk.inputFiles.find(nameIs("keepIn.dat")).src)
        .to.deep.equal([{ srcNode: src.ID, srcName: "keep.dat" }]);
      expect(srcFromDisk.next).to.deep.equal([]);
    });
    it("should remove the input file and the link on the other side", async ()=>{
      await removeInputFile(projectRootDir, dst.ID, "in.dat");
      const srcFromDisk = await readFromDisk(src.name);
      const dstFromDisk = await readFromDisk(dst.name);
      expect(dstFromDisk.inputFiles.map(getName)).to.deep.equal(["keepIn.dat"]);
      expect(srcFromDisk.outputFiles.find(nameIs("out.dat")).dst).to.deep.equal([]);
      expect(srcFromDisk.outputFiles.find(nameIs("keep.dat")).dst)
        .to.deep.equal([{ dstNode: dst.ID, dstName: "keepIn.dat", forceCopy: false }]);
    });
  });
});
