/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { promisify } from "node:util";
//eslint-disable-next-line camelcase
import { exec as exec_cb } from "node:child_process";
const exec = promisify(exec_cb);
import path from "node:path";
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
const expect = chai.expect;
chai.use(chaiAsPromised);

//helper
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { gitCommit } from "../../../app/core/gitOperator2.js";
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { getTempdRoot } from "../../../app/core/tempd.js";

//testee
import { exportProject } from "../../../app/core/exportProject.js";

//test data
const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "test_project.wheel");

describe("#export project", function () {
  this.timeout(10000);
  const projectName = "test_project";
  const tmpDir = getTempdRoot();

  const extractDir = path.resolve(testDirRoot, "tmp");
  let workflow0;
  beforeEach(async ()=>{
    await fs.ensureDir(tmpDir);
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, projectName, null, "test", "test@example.com");
    await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
    await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
    await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
    workflow0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
    await createNewComponent(projectRootDir, path.resolve(projectRootDir, workflow0.name), "task", { x: 10, y: 10 });
    await createNewComponent(projectRootDir, path.resolve(projectRootDir, workflow0.name), "task", { x: 10, y: 10 });
    await createNewComponent(projectRootDir, path.resolve(projectRootDir, workflow0.name), "task", { x: 10, y: 10 });
    await gitCommit(projectRootDir);
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });
  it("should export project as tar.gz", async ()=>{
    const url = await exportProject(projectRootDir);
    expect(url).to.be.a("string").and.match(new RegExp(`WHEEL_project_${projectName}.tgz`));
    const archiveFilename = path.join(tmpDir, "exportProject", url);
    expect(fs.statSync(archiveFilename).isFile()).to.be.true;
  });
  it("should export project even if not-committed files exist and exclude them", async ()=>{
    await fs.outputFile(path.resolve(projectRootDir, workflow0.name, "hoge"), "hoge");
    const url = await exportProject(projectRootDir);
    expect(url).to.be.a("string").and.match(new RegExp(`/.*WHEEL_project_${projectName}.tgz$`));
    await fs.ensureDir(extractDir);
    const archiveFilename = path.join(tmpDir, "exportProject", url);
    await exec(`tar xfz ${archiveFilename} -C ${extractDir} --strip 1`);
    expect(fs.existsSync(path.join(extractDir, workflow0.name, "hoge"))).to.be.false;
    expect(fs.statSync(path.join(extractDir, projectJsonFilename)).isFile()).to.be.true;
  });
  it("should export project and status changed to 'not-started'", async ()=>{
    const workflowJson = await fs.readJson(path.join(projectRootDir, workflow0.name, componentJsonFilename));
    workflowJson.state = "hoge";
    await fs.writeJson(path.join(projectRootDir, workflow0.name, componentJsonFilename), workflowJson);

    const projectJson = await fs.readJson(path.join(projectRootDir, projectJsonFilename));
    projectJson.state = "huga";
    await fs.writeJson(path.join(projectRootDir, projectJsonFilename), projectJson);
    await exec(`cd ${projectRootDir}&&git add -u&& git commit -m 'test'`);

    const url = await exportProject(projectRootDir);
    expect(url).to.be.a("string").and.match(new RegExp(`WHEEL_project_${projectName}.tgz`));
    await fs.ensureDir(extractDir);
    const archiveFilename = path.join(tmpDir, "exportProject", url);
    await exec(`tar xfz ${archiveFilename} -C ${extractDir} --strip 1`);

    const workflowJsonAfter = await fs.readJson(path.join(extractDir, workflow0.name, componentJsonFilename));
    expect(workflowJsonAfter.state).to.be.a("string").and.equal("not-started");
    const projectJsonAfter = await fs.readJson(path.join(extractDir, projectJsonFilename));
    expect(projectJsonAfter.state).to.be.a("string").and.equal("not-started");
  });
  it("should write the exporter's name, mail and memo to the exported project", async ()=>{
    const url = await exportProject(projectRootDir, "exporter", "exporter@example.com", "memo of the export");
    await fs.ensureDir(extractDir);
    const archiveFilename = path.join(tmpDir, "exportProject", url);
    await exec(`tar xfz ${archiveFilename} -C ${extractDir} --strip 1`);
    const projectJsonAfter = await fs.readJson(path.join(extractDir, projectJsonFilename));
    expect(projectJsonAfter.exportInfo.exporter).to.deep.equal({ name: "exporter", mail: "exporter@example.com", memo: "memo of the export" });
  });
  it("should mark the exported project as not changed, and leave the original one as it is", async ()=>{
    const original = await fs.readJson(path.join(projectRootDir, projectJsonFilename));
    const url = await exportProject(projectRootDir);
    await fs.ensureDir(extractDir);
    const archiveFilename = path.join(tmpDir, "exportProject", url);
    await exec(`tar xfz ${archiveFilename} -C ${extractDir} --strip 1`);
    expect((await fs.readJson(path.join(extractDir, projectJsonFilename))).exportInfo.notChanged).to.be.true;
    expect(await fs.readJson(path.join(projectRootDir, projectJsonFilename))).to.deep.equal(original);
  });
});
