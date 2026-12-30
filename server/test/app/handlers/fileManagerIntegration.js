/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import os from "os";
import fs from "fs-extra";
//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";
import sinonChai from "sinon-chai";
chai.use(sinonChai);
//testee
import { onGetFileList, onCreateNewFile, onCreateNewDir, onUploadFileSaved } from "../../../app/handlers/fileManager.js";
//helper function
import { gitInit, gitStatus } from "../../../app/core/gitOperator2.js";
import { projectList } from "../../../app/db/db.js";

//file area of the property panel with real files and git, without stubs
//(replaces the server side of the "file-area" tests of the removed Cypress E2E)
const testDirRoot = path.resolve("./WHEEL_TEST_TMP");

/**
 * call a handler that answers with a callback and return the answer
 * @param {Function} handler - handler
 * @param {...any} args - arguments except the callback
 * @returns {Promise<any>} answer
 */
function call(handler, ...args) {
  return new Promise((resolve)=>{
    handler(...args, resolve);
  });
}

/**
 * names in the answer of getFileList
 * @param {object[]} list - answer
 * @returns {string[]} names
 */
function names(list) {
  return list.map((e)=>{
    return e.name;
  });
}

describe("file area with real files (integration)", function () {
  this.timeout(20000);
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await gitInit(testDirRoot, "test user", "testUser@example.com");
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });
  it("lists a file created in a new sub directory under the sub directory, and stages both for git", async ()=>{
    const subDir = path.join(testDirRoot, "test-a");
    expect(await call(onCreateNewDir, testDirRoot, subDir)).to.deep.equal({ dirname: subDir, parent: testDirRoot });
    const filename = path.join(subDir, "test.txt");
    expect(await call(onCreateNewFile, testDirRoot, filename)).to.deep.equal({ filename, parent: subDir });

    expect(names(await call(onGetFileList, testDirRoot, { path: testDirRoot, mode: "underComponent" }))).to.include("test-a");
    expect(names(await call(onGetFileList, testDirRoot, { path: subDir, mode: "underComponent" }))).to.deep.equal(["test.txt"]);
    const { added } = await gitStatus(testDirRoot);
    expect(added).to.include.members(["test-a/.gitkeep", "test-a/test.txt"]);
  });
  it("lists files and directories created next to each other", async ()=>{
    for (const name of ["test-a", "test-b"]) {
      await call(onCreateNewFile, testDirRoot, path.join(testDirRoot, `${name}.txt`));
      await call(onCreateNewDir, testDirRoot, path.join(testDirRoot, name));
    }
    expect(names(await call(onGetFileList, testDirRoot, { path: testDirRoot, mode: "underComponent" }))).to.include.members(["test-a", "test-b", "test-a.txt", "test-b.txt"]);
  });
  describe("outside of the project (storage)", ()=>{
    let storageDir;
    beforeEach(async ()=>{
      storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "wheel-storage-"));
    });
    afterEach(async ()=>{
      await fs.remove(storageDir);
    });
    it("creates and lists files and directories, without adding them to the git repository of the project", async ()=>{
      const filename = path.join(storageDir, "stored.txt");
      const dirname = path.join(storageDir, "storedDir");
      expect(await call(onCreateNewFile, testDirRoot, filename)).to.deep.equal({ filename, parent: storageDir });
      expect(await call(onCreateNewDir, testDirRoot, dirname)).to.deep.equal({ dirname, parent: storageDir });
      expect(names(await call(onGetFileList, testDirRoot, { path: storageDir, mode: "underComponent" }))).to.include.members(["stored.txt", "storedDir"]);
      expect(await fs.pathExists(path.join(dirname, ".gitkeep"))).to.be.false;
      expect(await gitStatus(testDirRoot)).to.deep.equal({ added: [], modified: [], deleted: [], renamed: [], untracked: [] });
    });
  });
  describe("upload", ()=>{
    beforeEach(async ()=>{
      //an upload into a project needs a listed project which can be edited
      await fs.writeJson(path.join(testDirRoot, "prj.wheel.json"), { version: 2, name: "test_project", root: testDirRoot, state: "not-started", componentPath: {} });
      projectList.unshift({ path: testDirRoot });
    });
    afterEach(()=>{
      projectList.getAll().filter((row)=>{
        return row.path === testDirRoot;
      })
        .forEach((row)=>{
          projectList.remove(row.id);
        });
    });

    /**
     * create an uploaded file in a temporary place, as socketio-file-upload does
     * @param {string} orgName - original name of the file
     * @param {object} [meta] - additional meta data
     * @returns {Promise<object>} event of the uploader
     */
    async function uploaded(orgName, meta = {}) {
      const pathName = path.join(testDirRoot, `.upload-${orgName}`);
      await fs.outputFile(pathName, `content of ${orgName}`);
      return { file: { id: "upload-1", name: orgName, pathName, size: 100, success: true, meta: { projectRootDir: testDirRoot, currentDir: "comp0", clientID: "client-1", orgName, ...meta } } };
    }
    it("moves the uploaded file into the directory and stages it for git", async ()=>{
      await fs.ensureDir(path.join(testDirRoot, "comp0"));
      await onUploadFileSaved(await uploaded("input.dat"), { emit: sinon.stub(), on: sinon.stub(), off: sinon.stub() });
      expect(await fs.readFile(path.join(testDirRoot, "comp0", "input.dat"), "utf8")).to.equal("content of input.dat");
      expect(await fs.pathExists(path.join(testDirRoot, ".upload-input.dat"))).to.be.false;
      expect((await gitStatus(testDirRoot)).added).to.include("comp0/input.dat");
    });
    it("keeps the existing file and saves the upload with another name when the user chooses rename", async ()=>{
      await fs.outputFile(path.join(testDirRoot, "comp0", "input.dat"), "old");
      const socket = { connected: true, emit: sinon.stub(), on: sinon.stub(), once: sinon.stub(), off: sinon.stub() };
      //answer the conflict question as the client does
      socket.on.callsFake((event, handler)=>{
        handler({ uploadId: "upload-1", choice: "rename" });
      });
      await onUploadFileSaved(await uploaded("input.dat"), socket);
      expect(socket.emit).to.have.been.calledWith("uploadConflict", { filename: "input.dat", uploadId: "upload-1" });
      expect(await fs.readFile(path.join(testDirRoot, "comp0", "input.dat"), "utf8")).to.equal("old");
      expect(await fs.readFile(path.join(testDirRoot, "comp0", "input.dat.1"), "utf8")).to.equal("content of input.dat");
    });
  });
});
