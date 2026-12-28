/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "node:path";
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;

//helper
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { componentJsonFilename } from "../../../app/db/db.js";

//testee
import { rewriteHosts } from "../../../app/core/rewriteHosts.js";

//test data
const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "test_project.wheel");

/**
 * write the host of a component
 * @param {string} dir - component directory
 * @param {string} host - host label
 */
async function setHost(dir, host) {
  const filename = path.join(dir, componentJsonFilename);
  const componentJson = await fs.readJson(filename);
  componentJson.host = host;
  await fs.writeJson(filename, componentJson);
}

/**
 * read the host of a component
 * @param {string} dir - component directory
 * @returns {Promise<string>} - host label
 */
async function getHost(dir) {
  return (await fs.readJson(path.join(dir, componentJsonFilename))).host;
}

//the hosts of the components are replaced when a project is imported (hostMapDialog)
describe("#rewriteHosts", function () {
  this.timeout(10000);
  let task0;
  let task1;
  let task2;
  let workflow0;
  let task3;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test_project", null, "test", "test@example.com");
    task0 = path.resolve(projectRootDir, (await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 })).name);
    task1 = path.resolve(projectRootDir, (await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 })).name);
    task2 = path.resolve(projectRootDir, (await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 })).name);
    workflow0 = path.resolve(projectRootDir, (await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 })).name);
    task3 = path.resolve(workflow0, (await createNewComponent(projectRootDir, workflow0, "task", { x: 10, y: 10 })).name);
    await setHost(task0, "oldHost");
    await setHost(task1, "keptHost");
    await setHost(task2, "otherHost");
    await setHost(task3, "oldHost");
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });
  it("should replace the hosts in the map, also in the lower levels", async ()=>{
    await rewriteHosts(projectRootDir, { oldHost: "newHost", keptHost: "keptHost" });
    expect(await getHost(task0)).to.equal("newHost");
    expect(await getHost(task3)).to.equal("newHost");
    expect(await getHost(task1)).to.equal("keptHost");
    expect(await getHost(task2)).to.equal("otherHost");
    //a component without host (workflow) is not changed
    expect(await getHost(workflow0)).to.be.undefined;
  });
});
