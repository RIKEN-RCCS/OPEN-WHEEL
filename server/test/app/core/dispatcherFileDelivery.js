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
import Dispatcher from "../../../app/core/dispatcher.js";
import { eventEmitters } from "../../../app/core/global.js";
//helper functions
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addInputFile, addOutputFile } from "../../../app/core/componentFiles.js";
import { addFileLink } from "../../../app/core/componentLinks.js";

//delivery of outputFiles to the next component by symbolic links, on localhost, with real files
//(replaces the "symlink" tests of the removed Cypress E2E: 5 patterns of outputFile and inputFile)
describe("file delivery between components on localhost (integration)", function () {
  this.timeout(0);
  let rootWF;
  let previous;
  let next;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    rootWF = await fs.readJson(path.resolve(projectRootDir, componentJsonFilename));
    eventEmitters.set(projectRootDir, { emit: sinon.stub() });
    previous = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
    next = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
  });
  afterEach(()=>{
    eventEmitters.delete(projectRootDir);
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  /**
   * run the project
   * @returns {Promise<string>} state of the root workflow
   */
  async function run() {
    const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
    return DP.start();
  }

  /**
   * check that a path in the next component is a symbolic link to a file of the previous component
   * @param {string} dst - path relative to the next component
   * @param {string} src - path relative to the previous component
   */
  async function expectLink(dst, src) {
    const dstPath = path.resolve(projectRootDir, next.name, dst);
    expect((await fs.lstat(dstPath)).isSymbolicLink(), `${dst} is a symbolic link`).to.be.true;
    expect(await fs.realpath(dstPath)).to.equal(await fs.realpath(path.resolve(projectRootDir, previous.name, src)));
  }

  it("links the file with the same name when outputFile and inputFile have the same name", async ()=>{
    await addOutputFile(projectRootDir, previous.ID, "run.sh");
    await addInputFile(projectRootDir, next.ID, "run.sh");
    await addFileLink(projectRootDir, previous.ID, "run.sh", next.ID, "run.sh");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "run.sh"), "hoge");
    expect(await run()).to.equal("finished");
    await expectLink("run.sh", "run.sh");
  });
  it("links the file with the name of outputFile when the link is dropped without inputFile", async ()=>{
    //the graph sends the outputFile name as the inputFile name when an outputFile is dropped on a component
    await addOutputFile(projectRootDir, previous.ID, "run.sh");
    await addFileLink(projectRootDir, previous.ID, "run.sh", next.ID, "run.sh");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "run.sh"), "hoge");
    const nextJson = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
    expect(nextJson.inputFiles.map((e)=>{
      return e.name;
    })).to.deep.equal(["run.sh"]);
    expect(await run()).to.equal("finished");
    await expectLink("run.sh", "run.sh");
  });
  it("links the file with the name of inputFile when inputFile does not end with /", async ()=>{
    await addOutputFile(projectRootDir, previous.ID, "run.sh");
    await addInputFile(projectRootDir, next.ID, "input.sh");
    await addFileLink(projectRootDir, previous.ID, "run.sh", next.ID, "input.sh");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "run.sh"), "hoge");
    expect(await run()).to.equal("finished");
    await expectLink("input.sh", "run.sh");
    expect(await fs.pathExists(path.resolve(projectRootDir, next.name, "run.sh"))).to.be.false;
  });
  it("links the file under the directory when inputFile ends with /", async ()=>{
    await addOutputFile(projectRootDir, previous.ID, "run.sh");
    await addInputFile(projectRootDir, next.ID, "inputDir/");
    await addFileLink(projectRootDir, previous.ID, "run.sh", next.ID, "inputDir/");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "run.sh"), "hoge");
    expect(await run()).to.equal("finished");
    await expectLink("inputDir/run.sh", "run.sh");
  });
  it("links every matched file under inputFile as a directory when outputFile has glob and inputFile does not end with /", async ()=>{
    await addOutputFile(projectRootDir, previous.ID, "out*");
    await addInputFile(projectRootDir, next.ID, "inputDir");
    await addFileLink(projectRootDir, previous.ID, "out*", next.ID, "inputDir");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "out1"), "1");
    await fs.outputFile(path.resolve(projectRootDir, previous.name, "out2"), "2");
    expect(await run()).to.equal("finished");
    await expectLink("inputDir/out1", "out1");
    await expectLink("inputDir/out2", "out2");
  });
});
