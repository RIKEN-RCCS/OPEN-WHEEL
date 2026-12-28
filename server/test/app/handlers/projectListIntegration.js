/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//T1 replacement of the server part of test/cypress/e2e/home.cy.js (create, rename, change
//description, remove, remove from list; the Cypress test was removed).
//The handlers are called with real files and the real project list.
import path from "path";
import fs from "fs-extra";
import { projectList, projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";
import sinonChai from "sinon-chai";
chai.use(sinonChai);

//testee
import { onAddProject, onRenameProject, onRemoveProjects, onRemoveProjectsFromList } from "../../../app/handlers/projectList.js";
import { onUpdateProjectDescription } from "../../../app/handlers/projectController.js";

const testDirRoot = path.resolve("WHEEL_TEST_TMP");

/**
 * call a project list handler and wait for its callback
 * @param {(socket: object, ...args: Array<unknown>)=>Promise<void>} handler - handler in projectList.js
 * @param {...unknown} args - arguments except socket and callback
 * @returns {Promise<{result: unknown, socket: object}>} - value passed to the callback and the socket stub
 */
async function call(handler, ...args) {
  const socket = { emit: sinon.stub() };
  const result = await new Promise((resolve)=>{
    handler(socket, ...args, resolve);
  });
  return { result, socket };
}

/**
 * create project by the same handler as NEW button on the home screen
 * @param {string} name - project name without suffix
 * @param {string} description - project description
 * @returns {Promise<string>} - projectRootDir
 */
async function createProject(name, description = "") {
  const { result } = await call(onAddProject, path.join(testDirRoot, name), description);
  expect(result).to.be.true;
  return path.join(testDirRoot, `${name}.wheel`);
}

/**
 * get project list entry
 * @param {string} projectRootDir - project's root path
 * @returns {object|undefined} - entry in the project list
 */
function entryOf(projectRootDir) {
  return projectList.query("path", projectRootDir);
}

describe("project list handlers with real files (home screen)", function () {
  this.timeout(10000);
  let entriesBefore;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await fs.ensureDir(testDirRoot);
    entriesBefore = projectList.getAll().map((e)=>{
      return e.id;
    });
  });
  afterEach(async ()=>{
    //remove entries which are added by this test
    const added = projectList.getAll().filter((e)=>{
      return !entriesBefore.includes(e.id);
    })
      .map((e)=>{
        return e.id;
      });
    await projectList.removeMany(added);
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("create", ()=>{
    it("should create project directory with description and add it to the top of the list", async ()=>{
      const { result, socket } = await call(onAddProject, path.join(testDirRoot, "test_project"), "hoge description");
      expect(result).to.be.true;
      const projectRootDir = path.join(testDirRoot, "test_project.wheel");
      const projectJson = await fs.readJson(path.join(projectRootDir, projectJsonFilename));
      expect(projectJson.name).to.equal("test_project");
      expect(projectJson.description).to.equal("hoge description");
      expect(await fs.pathExists(path.join(projectRootDir, componentJsonFilename))).to.be.true;
      expect(await fs.pathExists(path.join(projectRootDir, ".git"))).to.be.true;
      expect(projectList.getAll()[0].path).to.equal(projectRootDir);
      expect(socket.emit).to.have.been.calledWith("projectList");
      const sent = socket.emit.getCall(0).args[1];
      expect(sent[0]).to.include({ name: "test_project", description: "hoge description" });
    });
    it("should not create project with a name which contains a character which can not be used", async ()=>{
      const { result } = await call(onAddProject, path.join(testDirRoot, "test*project"), "");
      expect(result).to.be.an("error");
      expect(await fs.pathExists(path.join(testDirRoot, "test*project.wheel"))).to.be.false;
      expect(entryOf(path.join(testDirRoot, "test*project.wheel"))).to.be.undefined;
    });
  });

  describe("rename and description", ()=>{
    it("should rename project directory, project name, root workflow name, and the list entry", async ()=>{
      const oldDir = await createProject("test_project");
      const id = entryOf(oldDir).id;
      const { result } = await call(onRenameProject, id, "renamed_project", oldDir);
      expect(result).to.be.true;
      const newDir = path.join(testDirRoot, "renamed_project.wheel");
      expect(await fs.pathExists(oldDir)).to.be.false;
      expect((await fs.readJson(path.join(newDir, projectJsonFilename))).name).to.equal("renamed_project");
      expect((await fs.readJson(path.join(newDir, componentJsonFilename))).name).to.equal("renamed_project");
      expect(projectList.get(id).path).to.equal(newDir);
    });
    it("should not rename project with a name which contains a character which can not be used", async ()=>{
      const oldDir = await createProject("test_project");
      const id = entryOf(oldDir).id;
      const { result } = await call(onRenameProject, id, "renamed*project", oldDir);
      expect(result).to.be.an("error");
      expect(await fs.pathExists(oldDir)).to.be.true;
      expect(projectList.get(id).path).to.equal(oldDir);
    });
    it("should save the changed description", async ()=>{
      const projectRootDir = await createProject("test_project", "before");
      await new Promise((resolve)=>{
        onUpdateProjectDescription(projectRootDir, "after", resolve);
      });
      expect((await fs.readJson(path.join(projectRootDir, projectJsonFilename))).description).to.equal("after");
    });
  });

  describe("remove", ()=>{
    it("should remove project from the list and remove its files", async ()=>{
      const projectRootDir = await createProject("test_project");
      const { result } = await call(onRemoveProjects, [entryOf(projectRootDir).id]);
      expect(result).to.be.true;
      expect(entryOf(projectRootDir)).to.be.undefined;
      expect(await fs.pathExists(projectRootDir)).to.be.false;
    });
    it("should remove projects selected in batch mode and keep the others", async ()=>{
      const p1 = await createProject("test_project1");
      const p2 = await createProject("test_project2");
      const p3 = await createProject("test_project3");
      const { result } = await call(onRemoveProjects, [entryOf(p1).id, entryOf(p2).id]);
      expect(result).to.be.true;
      expect(entryOf(p1)).to.be.undefined;
      expect(entryOf(p2)).to.be.undefined;
      expect(await fs.pathExists(p1)).to.be.false;
      expect(await fs.pathExists(p2)).to.be.false;
      expect(entryOf(p3)).not.to.be.undefined;
      expect(await fs.pathExists(p3)).to.be.true;
    });
    it("should remove project from the list but keep its files", async ()=>{
      const projectRootDir = await createProject("test_project");
      const { result } = await call(onRemoveProjectsFromList, [entryOf(projectRootDir).id]);
      expect(result).to.be.true;
      expect(entryOf(projectRootDir)).to.be.undefined;
      expect(await fs.pathExists(path.join(projectRootDir, projectJsonFilename))).to.be.true;
    });
    it("should remove projects selected in batch mode from the list but keep their files", async ()=>{
      const p1 = await createProject("test_project1");
      const p2 = await createProject("test_project2");
      const p3 = await createProject("test_project3");
      const { result } = await call(onRemoveProjectsFromList, [entryOf(p1).id, entryOf(p2).id]);
      expect(result).to.be.true;
      expect(entryOf(p1)).to.be.undefined;
      expect(entryOf(p2)).to.be.undefined;
      expect(entryOf(p3)).not.to.be.undefined;

      for (const dir of [p1, p2, p3]) {
        expect(await fs.pathExists(path.join(dir, projectJsonFilename))).to.be.true;
      }
    });
  });
});
