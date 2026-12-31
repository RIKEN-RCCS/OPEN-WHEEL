/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "path";
import fs from "fs-extra";
import SshClientWrapper from "ssh-client-wrapper";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";
import sinonChai from "sinon-chai";
chai.use(sinonChai);
import chaiAsPromised from "chai-as-promised";
chai.use(chaiAsPromised);
import Ajv from "ajv";
const ajv = new Ajv({ strict: false });

//test data
const testDirRoot = "WHEEL_TEST_TMP";
const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");
//testee
import Dispatcher, { replaceByNunjucksForBulkjob, writeParameterSetFile, addGatherFilesToRemoteTasks } from "../../../app/core/dispatcher.js";
import { eventEmitters } from "../../../app/core/global.js";

//helper functions
import { projectJsonFilename, componentJsonFilename } from "../../../app/db/db.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { updateComponentProperty } from "../../testUtil.js";
import { createNewComponent, renameComponentDir } from "../../../app/core/componentOperations.js";
import { removeExecuters } from "../../../app/core/executerManager.js";
import { removeTransferrers } from "../../../app/core/transferManager.js";
import { addInputFile, addOutputFile, renameOutputFile, toggleInputFileMandatory } from "../../../app/core/componentFiles.js";
import { addLink, addFileLink } from "../../../app/core/componentLinks.js";
import { validateComponents } from "../../../app/core/validateComponents.js";
import { scriptName, pwdCmd, scriptHeader, exit } from "../../testScript.js";
const scriptPwd = `${scriptHeader}\n${pwdCmd}`;
const wait = ()=>{
  return new Promise((resolve)=>{
    setTimeout(resolve, 10);
  });
};

import { remoteHost } from "../../../app/db/db.js";
import { addSsh } from "../../../app/core/sshManager.js";
import { _internal } from "../../../app/logSettings.js";
import { _internal as deliverFileInternal } from "../../../app/core/deliverFile.js";

describe("UT for Dispatcher class", function () {
  this.timeout(0);
  let rootWF;
  let projectJson;

  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    rootWF = await fs.readJson(path.resolve(projectRootDir, componentJsonFilename));
    eventEmitters.set(projectRootDir, { emit: sinon.stub() });
  });
  afterEach(()=>{
    eventEmitters.delete(projectRootDir);
  });
  after(async ()=>{
    if (!process.env.WHEEL_KEEP_FILES_AFTER_LAST_TEST) {
      await fs.remove(testDirRoot);
    }
  });

  describe("#replaceByNunjucksForBulkjob test", async ()=>{
    const templateRoot = path.resolve(testDirRoot, "templates");
    const targetFiles = ["template1.txt", "template2.txt"];
    const params = { key1: "value1", key2: "value2" };
    const bulkNumber = 42;
    const templates = {
      "template1.txt": "Hello, {{ key1 }}!",
      "template2.txt": "Goodbye, {{ key2 }}!"
    };

    beforeEach(async function () {
      await fs.ensureDir(templateRoot);

      for (const [file, content] of Object.entries(templates)) {
        await fs.outputFile(path.join(templateRoot, file), content);
      }
    });
    afterEach(async function () {
      await fs.remove(testDirRoot);
    });
    it("should replace target files and save with new filenames", async function () {
      await replaceByNunjucksForBulkjob(templateRoot, targetFiles, params, bulkNumber);
      const newFile1 = path.resolve(templateRoot, `${bulkNumber}.template1.txt`);
      const newFile2 = path.resolve(templateRoot, `${bulkNumber}.template2.txt`);
      expect(fs.statSync(newFile1).isFile()).to.be.true;
      expect(fs.readFileSync(newFile1, "utf-8")).to.equal("Hello, value1!");
      expect(fs.statSync(newFile2).isFile()).to.be.true;
      expect(fs.readFileSync(newFile2, "utf-8")).to.equal("Goodbye, value2!");
    });
    it("should throw an error if a target file does not exist", async function () {
      const invalidFiles = ["template1.txt", "nonexistent.txt"];
      try {
        await replaceByNunjucksForBulkjob(templateRoot, invalidFiles, params, bulkNumber);
      } catch (err) {
        expect(err).to.be.an.instanceof(Error);
        return;
      }
      expect.fail("should have thrown an error");
    });
    it("should handle empty targetFiles gracefully", async function () {
      await replaceByNunjucksForBulkjob(templateRoot, [], params, bulkNumber);
      //ファイルが作成されていないことを確認
      const files = await fs.readdir(templateRoot);
      expect(files).to.have.members(Object.keys(templates));
    });
  });

  describe("writeParameterSetFile test", function () {
    const templateRoot = path.resolve(testDirRoot, "templates");
    const targetFiles = ["file1.txt", "file2.txt"];
    const params = { key1: "value1", key2: "value2" };
    const bulkNumber = 42;
    beforeEach(async function () {
      await fs.ensureDir(templateRoot);

      for (const file of targetFiles) {
        await fs.outputFile(path.join(templateRoot, file), "content");
      }
    });
    afterEach(async function () {
      await fs.remove(testDirRoot);
    });
    it("should write parameters to parameterSet.wheel.txt", async function () {
      const parameterSetFilePath = path.resolve(templateRoot, "parameterSet.wheel.txt");
      await writeParameterSetFile(templateRoot, targetFiles, params, bulkNumber);
      expect(fs.statSync(parameterSetFilePath).isFile()).to.be.true;
      const expectedContent = [
        `BULKNUM_${bulkNumber}_TARGETNUM_0_FILE="./file1.txt"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_0_KEY="key1"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_0_VALUE="value1"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_FILE="./file2.txt"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_KEY="key2"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_VALUE="value2"`
      ].join("\n") + "\n";
      const actualContent = await fs.readFile(parameterSetFilePath, "utf-8");
      expect(actualContent).to.equal(expectedContent);
    });
    it("should handle empty targetFiles gracefully", async function () {
      const parameterSetFilePath = path.resolve(templateRoot, "parameterSet.wheel.txt");
      await writeParameterSetFile(templateRoot, [], {}, bulkNumber);
      expect(fs.existsSync(parameterSetFilePath)).to.be.false;
    });
    it("should append parameters to an existing file", async function () {
      const parameterSetFilePath = path.resolve(templateRoot, "parameterSet.wheel.txt");
      await fs.outputFile(parameterSetFilePath, "Initial content\n");
      await writeParameterSetFile(templateRoot, targetFiles, params, bulkNumber);
      const expectedContent = [
        `BULKNUM_${bulkNumber}_TARGETNUM_0_FILE="./file1.txt"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_0_KEY="key1"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_0_VALUE="value1"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_FILE="./file2.txt"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_KEY="key2"`,
        `BULKNUM_${bulkNumber}_TARGETNUM_1_VALUE="value2"`
      ].join("\n") + "\n";
      const actualContent = await fs.readFile(parameterSetFilePath, "utf-8");
      expect(actualContent).to.equal(expectedContent);
    });
    it("should throw an error if a file cannot be written", async function () {
      const nonWritableDir = path.resolve(testDirRoot, "nonWritable");
      await fs.ensureDir(nonWritableDir);
      await fs.chmod(nonWritableDir, 0o400); //読み取り専用に設定
      const invalidTemplateRoot = path.join(nonWritableDir, "templates");
      try {
        await writeParameterSetFile(invalidTemplateRoot, targetFiles, params, bulkNumber);
      } catch (err) {
        expect(err).to.be.an.instanceof(Error);
        return;
      }
      expect.fail("should have thrown an error");
      //権限を元に戻してディレクトリを削除
      await fs.chmod(nonWritableDir, 0o700);
      await fs.remove(nonWritableDir);
    });
  });

  describe("addGatherFilesToRemoteTasks test", function () {
    const instanceRoot = path.resolve(testDirRoot, "instance");
    const taskRelDir = "task0";
    const taskDir = path.join(instanceRoot, taskRelDir);
    const logger = ()=>{};

    beforeEach(async function () {
      await fs.ensureDir(taskDir);
    });
    afterEach(async function () {
      await fs.remove(testDirRoot);
    });

    /**
     * Write a minimal task component JSON to taskDir.
     * @param {object} overrides - properties to merge into the default task JSON
     */
    async function writeTaskJson(overrides = {}) {
      const base = {
        type: "task",
        name: "task0",
        host: "remoteServer",
        include: [],
        exclude: [],
        outputFiles: []
      };
      await fs.writeJson(path.join(taskDir, "cmp.wheel.json"), { ...base, ...overrides });
    }

    it("should add rendered srcName to include for a remote task", async function () {
      await writeTaskJson();
      const gatherRecipe = [{ srcNode: taskRelDir, srcName: "result_{{ N }}", dstName: "out/result_{{ N }}" }];
      const params = { N: 1 };
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include).to.include("result_1");
    });

    it("should remove the rendered srcName from exclude if present", async function () {
      await writeTaskJson({ exclude: ["result_1", "other.dat"] });
      const gatherRecipe = [{ srcNode: taskRelDir, srcName: "result_{{ N }}", dstName: "out/" }];
      const params = { N: 1 };
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.exclude).to.not.include("result_1");
      expect(updated.exclude).to.include("other.dat");
      expect(updated.include).to.include("result_1");
    });

    it("should skip entries without srcNode", async function () {
      await writeTaskJson();
      const gatherRecipe = [{ srcName: "result.dat", dstName: "out/result.dat" }];
      const params = {};
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include).to.be.empty;
    });

    it("should skip local tasks", async function () {
      await writeTaskJson({ host: "localhost" });
      const gatherRecipe = [{ srcNode: taskRelDir, srcName: "result.dat", dstName: "out/result.dat" }];
      const params = {};
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include).to.be.empty;
    });

    it("should skip if srcName is already in outputFiles", async function () {
      await writeTaskJson({ outputFiles: [{ name: "result.dat", dst: [] }] });
      const gatherRecipe = [{ srcNode: taskRelDir, srcName: "result.dat", dstName: "out/result.dat" }];
      const params = {};
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include).to.be.empty;
    });

    it("should not duplicate if srcName is already in include", async function () {
      await writeTaskJson({ include: ["result.dat"] });
      const gatherRecipe = [{ srcNode: taskRelDir, srcName: "result.dat", dstName: "out/result.dat" }];
      const params = {};
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include.filter((e)=>{
        return e === "result.dat";
      })).to.have.lengthOf(1);
    });

    it("should handle an empty gatherRecipe without error", async function () {
      await writeTaskJson();
      await addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, [], {}, logger);
      const updated = await fs.readJson(path.join(taskDir, "cmp.wheel.json"));
      expect(updated.include).to.be.empty;
    });
  });

  describe("a directory and files under it delivered from different components to one inputFile", ()=>{
    let wfA;
    let wfB;
    let wfC;
    beforeEach(async ()=>{
      wfA = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      wfB = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      wfC = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      await addOutputFile(projectRootDir, wfA.ID, "out");
      await addOutputFile(projectRootDir, wfB.ID, "out/*");
      await addInputFile(projectRootDir, wfC.ID, "in/");
      await addFileLink(projectRootDir, wfA.ID, "out", wfC.ID, "in/");
      await addFileLink(projectRootDir, wfB.ID, "out/*", wfC.ID, "in/");
      await fs.outputFile(path.resolve(projectRootDir, wfA.name, "out", "a.txt"), "a");

      for (let i = 0; i < 20; i++) {
        await fs.outputFile(path.resolve(projectRootDir, wfB.name, "out", `b${i}.txt`), `b${i}`);
      }
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    const check = async ()=>{
      //the directory of the upstream component is not changed
      expect(await fs.readdir(path.resolve(projectRootDir, wfA.name, "out"))).to.deep.equal(["a.txt"]);
      //every file is delivered under a real directory of the downstream component
      const inOut = path.resolve(projectRootDir, wfC.name, "in", "out");
      expect((await fs.lstat(inOut)).isSymbolicLink()).to.be.false;
      expect(await fs.readFile(path.resolve(inOut, "a.txt"), "utf8")).to.equal("a");

      for (let i = 0; i < 20; i++) {
        expect(await fs.readFile(path.resolve(inOut, `b${i}.txt`), "utf8")).to.equal(`b${i}`);
      }
    };
    it("should deliver them under a real directory without writing into the directory of the upstream component", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await check();
    });
    it("should not remove a file outside of the project through a link in the downstream component", async ()=>{
      const elsewhere = path.resolve(testDirRoot, "elsewhere");
      await fs.outputFile(path.resolve(elsewhere, "out"), "not ours");
      await fs.ensureSymlink(elsewhere, path.resolve(projectRootDir, wfC.name, "in"), "dir");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      const problem = await DP.start().catch((err)=>{
        return err;
      });
      expect(String(problem)).to.include("is not a place for files inside the folder of that component");
      expect(await fs.readdir(elsewhere)).to.deep.equal(["out"]);
      expect(await fs.readFile(path.resolve(elsewhere, "out"), "utf8")).to.equal("not ours");
    });
    it("should deliver the rest of a directory that contains .git or a project file of WHEEL", async ()=>{
      const out = path.resolve(projectRootDir, wfA.name, "out");
      await fs.outputFile(path.resolve(out, ".git", "HEAD"), "ref: refs/heads/main");
      await fs.outputFile(path.resolve(out, "prj.wheel.json"), "{}");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      const inOut = path.resolve(projectRootDir, wfC.name, "in", "out");
      expect(await fs.readFile(path.resolve(inOut, "a.txt"), "utf8")).to.equal("a");
      expect(await fs.readFile(path.resolve(inOut, "b19.txt"), "utf8")).to.equal("b19");
      expect(await fs.pathExists(path.resolve(inOut, ".git"))).to.be.false;
      expect(await fs.pathExists(path.resolve(inOut, "prj.wheel.json"))).to.be.false;
    });
    it("should replace a link to the directory left by an earlier run", async ()=>{
      await fs.ensureSymlink(path.resolve(projectRootDir, wfA.name, "out"), path.resolve(projectRootDir, wfC.name, "in", "out"), "dir");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await check();
    });
  });

  describe("#outputFile delivery functionality", async ()=>{
    let previous;
    let next;
    let storage;
    const storageArea = path.resolve(testDirRoot, "storageArea");
    beforeEach(async ()=>{
      previous = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      next = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      storage = await createNewComponent(projectRootDir, projectRootDir, "storage", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, storage.ID, "storagePath", storageArea);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should make link from outputFile to inputFile", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "a");
      await addInputFile(projectRootDir, next.ID, "b");
      await addFileLink(projectRootDir, previous.ID, "a", next.ID, "b");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "a"), "hoge");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "a"))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, next.name, "b")).isFile()).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, next.name, "b"), "utf-8")).to.equal(fs.readFileSync(path.resolve(projectRootDir, previous.name, "a"), "utf-8"));
    });
    it("should do nothing if outputFile has glob which match nothing", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "a*");
      await addInputFile(projectRootDir, next.ID, "b");
      await addFileLink(projectRootDir, previous.ID, "a*", next.ID, "b");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "b"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "a*"))).to.be.false;
    });
    it("should accept environment variable as part of outputFile name ", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "{{ WHEEL_CURRENT_INDEX }}a");
      await addInputFile(projectRootDir, next.ID, "b");
      await addFileLink(projectRootDir, previous.ID, "{{ WHEEL_CURRENT_INDEX }}a", next.ID, "b");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "3a"), "hoge");
      projectJson.env = { WHEEL_CURRENT_INDEX: 3 };
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, projectJson.env, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "3a"))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, next.name, "b")).isFile()).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, next.name, "b"), "utf-8")).to.equal(fs.readFileSync(path.resolve(projectRootDir, previous.name, "3a"), "utf-8"));
    });
    it("should accept environment variable as part of inputFile name ", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "a");
      await addInputFile(projectRootDir, next.ID, "b{{ WHEEL_CURRENT_INDEX }}");
      await addFileLink(projectRootDir, previous.ID, "a", next.ID, "b{{ WHEEL_CURRENT_INDEX }}");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "a"), "hoge");
      projectJson.env = { WHEEL_CURRENT_INDEX: "hoge" };
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, projectJson.env, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "a"))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, next.name, "bhoge")).isFile()).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, next.name, "bhoge"), "utf-8")).to.equal(fs.readFileSync(path.resolve(projectRootDir, previous.name, "a"), "utf-8"));
    });
    it("should copy files from storage component's outputFile to inputFile", async ()=>{
      await addOutputFile(projectRootDir, storage.ID, "a");
      await addInputFile(projectRootDir, next.ID, "b");
      await addFileLink(projectRootDir, storage.ID, "a", next.ID, "b");
      await fs.outputFile(path.join(storageArea, "a"), "hoge");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, next.name, "a"))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, next.name, "b")).isFile()).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, next.name, "b"), "utf-8")).to.equal(fs.readFileSync(path.resolve(storageArea, "a"), "utf-8"));
      const stats = await fs.lstat(path.resolve(projectRootDir, next.name, "b"));
      expect(stats.isSymbolicLink()).to.be.false;
    });
    it("should move storage component's inputFile to storagePath", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "a");
      await addInputFile(projectRootDir, storage.ID, "b");
      await addFileLink(projectRootDir, previous.ID, "a", storage.ID, "b");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "a"), "hoge");
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, storage.name, "a"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, storage.name, "b"))).to.be.false;
      expect(fs.statSync(path.resolve(storageArea, "b")).isFile()).to.be.true;
      expect(fs.readFileSync(path.resolve(storageArea, "b"), "utf-8")).to.equal(fs.readFileSync(path.resolve(projectRootDir, previous.name, "a"), "utf-8"));
    });
    describe("run on remote host", ()=>{
      let ssh;
      const remotehostName = process.env.WHEEL_TEST_REMOTEHOST;
      const password = process.env.WHEEL_TEST_REMOTE_PASSWORD;
      before(async function () {
        if (!remotehostName) {
          console.log("remote exec test will be skipped because WHEEL_TEST_REMOTEHOST is not set");
          this.skip();
        }

        if (!password) {
          console.log("remote exec test will be done without password because WHEEL_TEST_REMOTE_PASSWORD is not set");
        }
        const hostInfo = remoteHost.query("name", remotehostName);
        if (!hostInfo) {
          console.log(`remote exec test will be skipped because host '${remotehostName}' is not found in remoteHost database`);
          this.skip();
        }
        hostInfo.password = password;
        hostInfo.noStrictHostKeyChecking = true;
        ssh = new SshClientWrapper(hostInfo);

        try {
          const rt = await ssh.canConnect();

          if (!rt) {
            throw new Error("canConnect failed");
          }
          addSsh(projectRootDir, hostInfo, ssh);
        } catch (e) {
          //a skipped test would hide that nothing was run on the test server
          throw new Error(`ssh connection failed to ${remotehostName}: ${e.message}`, { cause: e });
        }
      });
      after(async ()=>{
        if (ssh) {
          await ssh.disconnect();
        }
      });
      describe("[reproduction test] subsequent component can get inputFile from remote storage component", ()=>{
        const remoteStorageArea = `/tmp/${storageArea}`;
        beforeEach(async ()=>{
          await updateComponentProperty(projectRootDir, storage.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage.ID, "storagePath", remoteStorageArea);
          await addOutputFile(projectRootDir, storage.ID, "a");
          await addInputFile(projectRootDir, next.ID, "b");
          await addFileLink(projectRootDir, storage.ID, "a", next.ID, "b");
          await ssh.exec(`mkdir -p ${remoteStorageArea} && echo hoge > ${remoteStorageArea}/a`);
        });
        it("should deliver file as real file", async ()=>{
          const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
          expect(await DP.start()).to.be.equal("finished");
          expect(fs.existsSync(path.resolve(projectRootDir, next.name, "a"))).to.be.false;
          expect(fs.statSync(path.resolve(projectRootDir, next.name, "b")).isFile()).to.be.true;
          const stats = await fs.lstat(path.resolve(projectRootDir, next.name, "b"));
          expect(stats.isSymbolicLink()).to.be.false;
        });
      });
      describe("shared storage between localhost and remote host", function () {
        const sharedStorageOnRemote = "/data/shared";
        //Use /mnt/shared in Docker container, /tmp/WHEEL_TEST/shared on native host
        //Both are mounted to the same host directory via compose.yml
        const sharedStorageOnLocal = fs.existsSync("/mnt/shared") ? "/mnt/shared" : "/tmp/WHEEL_TEST/shared";

        const storageArea0 = path.resolve(sharedStorageOnLocal, "storage0");
        const storageArea2 = path.resolve(sharedStorageOnLocal, "storage2");
        let storage0;
        let task1;
        let storage2;

        beforeEach(async ()=>{
          //Pre-cleanup: ensure clean state even if a previous afterEach failed silently.
          //Must handle cross-ownership: testuser (SSH) creates dirs owned by UID 1000, runner creates dirs owned by UID 1001.
          //SSH: chmod testuser-owned dirs to 777 so runner can delete their contents, then delete what testuser can.
          await ssh.exec(`find ${sharedStorageOnRemote} -mindepth 1 -type d -exec chmod 777 {} \\; 2>/dev/null; find ${sharedStorageOnRemote} -mindepth 1 -delete 2>/dev/null; rm -rf /home/testuser/dummy_start_time 2>/dev/null`);
          //Local: clean up runner-owned files and testuser dirs that are now world-writable.
          await fs.emptyDir(sharedStorageOnLocal);

          storage0 = await createNewComponent(projectRootDir, projectRootDir, "storage", { x: 0, y: 0 });
          task1 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 0 });
          storage2 = await createNewComponent(projectRootDir, projectRootDir, "storage", { x: 20, y: 0 });
          projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
          await updateComponentProperty(projectRootDir, storage0.ID, "storagePath", storageArea0);
          await updateComponentProperty(projectRootDir, storage2.ID, "storagePath", storageArea2);
          //Create script that produces output file
          const script = `${scriptHeader}\ncat in0.txt > out1.txt`;
          await fs.outputFile(path.resolve(projectRootDir, task1.name, scriptName), script);
          await updateComponentProperty(projectRootDir, task1.ID, "script", scriptName);
          await addOutputFile(projectRootDir, storage0.ID, "out0.txt");
          await addInputFile(projectRootDir, task1.ID, "in0.txt");
          await addFileLink(projectRootDir, storage0.ID, "out0.txt", task1.ID, "in0.txt");
          await addOutputFile(projectRootDir, task1.ID, "out1.txt");
          await addInputFile(projectRootDir, storage2.ID, "in1.txt");
          await addFileLink(projectRootDir, task1.ID, "out1.txt", storage2.ID, "in1.txt");

          //Create shared storage directory
          await fs.ensureDir(sharedStorageOnLocal);
          await ssh.exec(`mkdir -p ${sharedStorageOnRemote}`);

          //Setup remotehost with sharedWithLocalhost (already configured in remotehost.json)
          const hostInfo = remoteHost.query("name", remotehostName);
          hostInfo.sharedWithLocalhost = true;
          hostInfo.localSharedPath = sharedStorageOnLocal; //Use the actual local path
          hostInfo.sharedPath = sharedStorageOnRemote;
        });

        afterEach(async ()=>{
          //Cross-ownership cleanup: chmod testuser-owned dirs to 777 so runner can delete contents,
          //then SSH delete testuser files, then local delete runner files.
          const remoteHostInfo = remoteHost.query("name", remotehostName);
          const remoteTaskBaseDir = remoteHostInfo ? `${remoteHostInfo.path}/dummy_start_time` : "/home/testuser/dummy_start_time";
          await ssh.exec(`find ${sharedStorageOnRemote} -mindepth 1 -type d -exec chmod 777 {} \\; 2>/dev/null; find ${sharedStorageOnRemote} -mindepth 1 -delete 2>/dev/null; rm -rf ${remoteTaskBaseDir} 2>/dev/null`);
          await fs.emptyDir(sharedStorageOnLocal);

          //Clean up global state to prevent interference with other tests
          removeExecuters(projectRootDir);
          removeTransferrers(projectRootDir);

          //Reset hostInfo to clean state
          const hostInfo = remoteHost.query("name", remotehostName);
          if (hostInfo) {
            delete hostInfo.sharedWithLocalhost;
            delete hostInfo.localSharedPath;
            delete hostInfo.sharedPath;
          }
        });

        it("should deliver files from localhost storage to remote via shared storage", async ()=>{
          //Setup: storage0 on localhost (shared), task1 on remote, storage2 on remote (shared)
          await updateComponentProperty(projectRootDir, task1.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage2.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage2.ID, "storagePath", `${sharedStorageOnRemote}/storage2`);
          await fs.ensureDir(storageArea0);
          await fs.chmod(storageArea0, 0o777); //Allow testuser (container) to delete this directory during cleanup
          await fs.outputFile(path.resolve(storageArea0, "out0.txt"), "test data from localhost");

          const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy_start_time", projectJson.componentPath, {}, "");
          expect(await DP.start()).to.be.equal("finished");

          //Verify storage2 received file via shared storage (symlink on remote)
          const testCmd = `test -f /data/shared/storage2/in1.txt`;
          const rt = await ssh.exec(testCmd);
          expect(rt).to.equal(0);
        });

        it("should deliver files from remote storage to localhost via shared storage", async ()=>{
          //Setup: storage0 on remote, task1 on localhost, storage2 on localhost
          await updateComponentProperty(projectRootDir, storage0.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage0.ID, "storagePath", `${sharedStorageOnRemote}/storage0`);
          await ssh.exec(`mkdir -p ${sharedStorageOnRemote}/storage0 && echo "test data from remote" > ${sharedStorageOnRemote}/storage0/out0.txt`);

          const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy_start_time", projectJson.componentPath, {}, "");
          expect(await DP.start()).to.be.equal("finished");

          //Verify task1 received file via symlink
          const task1InputPath = path.resolve(projectRootDir, task1.name, "in0.txt");
          expect(fs.existsSync(task1InputPath)).to.be.true;
        });

        it("should handle localhost storage -> remote task -> remote storage chain", async ()=>{
          //Setup: storage0 localhost (shared), task1 remote, storage2 remote (shared)
          await updateComponentProperty(projectRootDir, task1.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage2.ID, "host", remotehostName);
          await updateComponentProperty(projectRootDir, storage2.ID, "storagePath", `${sharedStorageOnRemote}/storage2`);
          await fs.ensureDir(storageArea0);
          await fs.chmod(storageArea0, 0o777); //Allow testuser (container) to delete this directory during cleanup
          await fs.outputFile(path.resolve(storageArea0, "out0.txt"), "chain test");

          const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy_start_time", projectJson.componentPath, {}, "");
          expect(await DP.start()).to.be.equal("finished");

          //Verify storage2 received file via shared storage (remote to remote symlink)
          const testCmd = `test -f /data/shared/storage2/in1.txt`;
          const rt = await ssh.exec(testCmd);
          expect(rt).to.equal(0);
        });
      });
    });
  });
  describe("#For component", ()=>{
    let for0;
    beforeEach(async ()=>{
      for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should copy 3 times and delete all component", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "keep", 0);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_1`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_2`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });

    it("should work with negative step number", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "end", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "start", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", -1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_0`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should work with step number which is greater than 1", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 3);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 2);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_2`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_3`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_4`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_5`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 2,
            maximum: 2

          },
          numTotal: {
            type: "integer",
            minimum: 2,
            maximum: 2
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should work beyond 0", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", -1);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_-1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_0`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_2`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should copy 3 times and back to original component", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_0`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3
          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should copy 3 times and delete all", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "keep", 0);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_1`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_2`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should copy 3 times and keep last", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "keep", 1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_1`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });
    it("should copy 3 times and keep last 2", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "keep", 2);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_0`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(for0Json)).to.be.true;
    });

    it("should auto-escalate the instance directory separator to \"__\" instead of overwriting an existing sibling component", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);

      //create a real sibling component whose name collides with the instance
      //directory name the loop would otherwise use for index 1 (i.e. "for0_1")
      const collidingComponent = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, collidingComponent.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, collidingComponent.name, scriptName), scriptPwd);
      await renameComponentDir(projectRootDir, collidingComponent.ID, `${for0.name}_1`);
      //mark it subComponent:true so the dispatcher's directory-scan-based
      //getChildren() (workflowUtil.js) does not ALSO independently dispatch
      //it as a sibling task - unrelated to the naming-collision defect
      //under test here.
      const collidingComponentPath = path.resolve(projectRootDir, `${for0.name}_1`, componentJsonFilename);
      const collidingComponentJson = await fs.readJson(collidingComponentPath);
      collidingComponentJson.subComponent = true;
      await fs.writeJson(collidingComponentPath, collidingComponentJson, { spaces: 4 });

      const projectJsonAfterSetup = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJsonAfterSetup.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      //the pre-existing sibling component must be left completely untouched...
      const afterJson = await fs.readJson(collidingComponentPath);
      expect(afterJson.ID).to.equal(collidingComponent.ID);
      expect(afterJson.type).to.equal("task");
      //...because the loop switched to "__" for ALL of its own instances instead
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}__0`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}__1`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}__2`))).to.be.true;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.instanceDirSeparator).to.equal("__");
    });

    it("should also escalate when a plain, non-component directory collides with an instance directory name", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);

      //a plain directory with no cmp.wheel.json at all, sitting where the
      //loop would otherwise create its "for0_1" instance directory
      await fs.ensureDir(path.resolve(projectRootDir, `${for0.name}_1`));
      await fs.outputFile(path.resolve(projectRootDir, `${for0.name}_1`, "not_a_component.txt"), "leave me alone");

      const projectJsonAfterSetup = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJsonAfterSetup.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      //the plain directory must be left untouched and never turned into a component...
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, "not_a_component.txt"), "utf-8")).to.equal("leave me alone");
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_1`, componentJsonFilename))).to.be.false;
      //...because the loop switched to "__" for its own instance
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}__0`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}__1`))).to.be.true;
    });

    it("should escalate past \"__\" to \"___\" when both are already taken", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);

      await fs.ensureDir(path.resolve(projectRootDir, `${for0.name}_1`));
      await fs.ensureDir(path.resolve(projectRootDir, `${for0.name}__1`));

      const projectJsonAfterSetup = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJsonAfterSetup.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}___0`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}___1`))).to.be.true;
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.instanceDirSeparator).to.equal("___");
    });

    it("should keep the plain \"_\" separator when there is no collision", async ()=>{
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);

      const projectJsonAfterSetup = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJsonAfterSetup.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.instanceDirSeparator).to.equal("_");
    });
  });

  describe("Parameter Study with a file parameter whose glob matches no file", ()=>{
    let PS0;
    beforeEach(async ()=>{
      PS0 = await createNewComponent(projectRootDir, projectRootDir, "PS", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, PS0.ID, "parameterFile", "input.txt.json");
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      await fs.outputFile(path.join(projectRootDir, "PS0", "input.txt"), "%%KEYWORD1%%");
      await fs.writeJson(path.join(projectRootDir, "PS0", "input.txt.json"), {
        version: 2,
        targetFiles: [{ targetName: "input.txt" }],
        params: [{ keyword: "KEYWORD1", type: "files", files: ["nomatch*"] }]
      }, { spaces: 4 });
    });
    it("should make the PS failed with an error that tells the glob matches no file", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      let err = null;
      try {
        await DP.start();
      } catch (e) {
        err = e;
      }
      expect(err).to.be.an("error");
      expect(err.message).to.include("KEYWORD1").and.to.include("nomatch*");
      expect((await fs.readJson(path.resolve(projectRootDir, PS0.name, componentJsonFilename))).state).to.equal("failed");
    });
  });

  describe("#Parameter Study", ()=>{
    let PS0;
    beforeEach(async ()=>{
      PS0 = await createNewComponent(projectRootDir, projectRootDir, "PS", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, PS0.ID, "parameterFile", "input.txt.json");
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      await fs.outputFile(path.join(projectRootDir, "PS0", "input.txt"), "%%KEYWORD1%%");
      const parameterSetting = {
        version: 2,
        target_file: "input.txt",
        target_param: [
          {
            target: "hoge",
            keyword: "KEYWORD1",
            type: "integer",
            min: 1,
            max: 3,
            step: 1,
            list: ""
          }
        ]
      };
      await fs.writeJson(path.join(projectRootDir, "PS0", "input.txt.json"), parameterSetting, { spaces: 4 });
      await updateComponentProperty(projectRootDir, PS0.ID, "deleteLoopInstance", true);
    });
    it("should delete all loop instance", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${PS0.name}_KEYWORD1_1`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${PS0.name}_KEYWORD1_2`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${PS0.name}_KEYWORD1_3`))).to.be.false;
      const ps0Json = await fs.readJson(path.resolve(projectRootDir, PS0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3

          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      const validate = ajv.compile(schema);
      expect(validate(ps0Json)).to.be.true;
    });
  });
  describe("unknown in an instance of a loop or PS (unknown was not passed to the loop or PS)", ()=>{
    let originalStart;

    /**
     * make the dispatchers of the given instance directories return "unknown", as when a task inside
     * became unknown; the other dispatchers run as usual
     * @param {string[]} unknownInstances - names of the instance directories
     */
    function stubInstanceState(unknownInstances) {
      originalStart = Dispatcher.prototype.start;
      sinon.stub(Dispatcher.prototype, "start").callsFake(function () {
        if (unknownInstances.includes(path.basename(this.cwfDir))) {
          return Promise.resolve("unknown");
        }
        return originalStart.call(this);
      });
    }
    afterEach(()=>{
      sinon.restore();
    });
    it("should make the for loop and the project unknown when one of the instances is unknown", async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      stubInstanceState([`${for0.name}_1`]);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("unknown");
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.state).to.equal("unknown");
      expect(for0Json.numFinished).to.equal(2);
      expect(for0Json.numFailed).to.equal(1);
    });
    it("should make the for loop unknown, not failed, when one instance is failed and another is unknown", async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      originalStart = Dispatcher.prototype.start;
      sinon.stub(Dispatcher.prototype, "start").callsFake(function () {
        const name = path.basename(this.cwfDir);
        if (name === `${for0.name}_0`) {
          return Promise.resolve("failed");
        }
        if (name === `${for0.name}_1`) {
          return Promise.resolve("unknown");
        }
        return originalStart.call(this);
      });
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("unknown");
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.state).to.equal("unknown");
    });
    it("should make the for loop finished when it is re-run after a failed instance and every trip succeeds (it stayed failed)", async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 1);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      originalStart = Dispatcher.prototype.start;
      let failFirstTrip = true;
      sinon.stub(Dispatcher.prototype, "start").callsFake(function () {
        if (failFirstTrip && path.basename(this.cwfDir) === `${for0.name}_0`) {
          return Promise.resolve("failed");
        }
        return originalStart.call(this);
      });
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("failed");
      failFirstTrip = false;
      const DP2 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP2.start()).to.equal("finished");
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      expect(for0Json.state).to.equal("finished");
      expect(for0Json.numFailed).to.equal(0);
    });
    it("should make the PS and the project unknown when one of the instances is unknown", async ()=>{
      const PS0 = await createNewComponent(projectRootDir, projectRootDir, "PS", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, PS0.ID, "parameterFile", "input.txt.json");
      await fs.outputFile(path.join(projectRootDir, PS0.name, "input.txt"), "%%KEYWORD1%%");
      await fs.writeJson(path.join(projectRootDir, PS0.name, "input.txt.json"), {
        version: 2,
        target_file: "input.txt",
        target_param: [{ target: "hoge", keyword: "KEYWORD1", type: "integer", min: 1, max: 3, step: 1, list: "" }]
      }, { spaces: 4 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      stubInstanceState([`${PS0.name}_KEYWORD1_2`]);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("unknown");
      const ps0Json = await fs.readJson(path.resolve(projectRootDir, PS0.name, componentJsonFilename));
      expect(ps0Json.state).to.equal("unknown");
      expect(ps0Json.numFinished).to.equal(2);
      expect(ps0Json.numFailed).to.equal(1);
    });
  });
  describe("#Foreach component", ()=>{
    let foreach0;
    beforeEach(async ()=>{
      foreach0 = await createNewComponent(projectRootDir, projectRootDir, "foreach", { x: 10, y: 10 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      await updateComponentProperty(projectRootDir, foreach0.ID, "indexList", ["foo", "bar", "baz", "fizz"]);
    });
    it("should copy 3 times and delete all component", async ()=>{
      await updateComponentProperty(projectRootDir, foreach0.ID, "keep", 0);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_foo`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_bar`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_baz`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_fizz`))).to.be.false;
    });
    it("should copy 3 times and keep last component", async ()=>{
      await updateComponentProperty(projectRootDir, foreach0.ID, "keep", 1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_foo`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_bar`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_baz`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${foreach0.name}_fizz`)).isDirectory()).to.be.true;
    });
    it("should copy 3 times and keep last 2 component", async ()=>{
      await updateComponentProperty(projectRootDir, foreach0.ID, "keep", 2);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_foo`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${foreach0.name}_bar`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${foreach0.name}_baz`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${foreach0.name}_fizz`)).isDirectory()).to.be.true;
    });
  });

  describe("#While component", ()=>{
    let while0;
    beforeEach(async ()=>{
      while0 = await createNewComponent(projectRootDir, projectRootDir, "while", { x: 10, y: 10 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      await updateComponentProperty(projectRootDir, while0.ID, "condition", "WHEEL_CURRENT_INDEX < 3");
    });
    it("should copy 3 times and delete all component", async ()=>{
      await updateComponentProperty(projectRootDir, while0.ID, "keep", 0);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_1`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_2`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_3`))).to.be.false;
    });
    it("should copy 3 times and keep last component", async ()=>{
      await updateComponentProperty(projectRootDir, while0.ID, "keep", 1);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_1`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${while0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_3`))).to.be.false;
    });
    it("should copy 3 times and keep last 2 component", async ()=>{
      await updateComponentProperty(projectRootDir, while0.ID, "keep", 2);
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_0`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${while0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${while0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_3`))).to.be.false;
    });
    //reproduction test: while component's loop condition set by
    //a JavaScript expression does not work)
    //repro steps: 1. set while component's loop condition with a JavaScript expression
    //2. try to run the project
    //this test follows the exact repro steps: it first runs validateComponents() (which is
    //what the server calls when the user tries to run a project, see onRunProject in
    //projectController.js) to confirm the JS expression condition does not get rejected as an
    //invalid condition, and then actually executes the project via Dispatcher to confirm the
    //while loop honors the JavaScript condition instead of e.g. looping forever, not looping at
    //all, or being (mis)treated as a script file path.
    it("should accept and honor a JavaScript expression as the loop condition when the project is run", async ()=>{
      //condition intentionally re-set here (beforeEach already sets "WHEEL_CURRENT_INDEX < 3")
      //to make this test self-contained and explicit about what is being reproduced
      await updateComponentProperty(projectRootDir, while0.ID, "condition", "WHEEL_CURRENT_INDEX < 3");
      await updateComponentProperty(projectRootDir, while0.ID, "keep", 1);

      //step 2 of the repro: "try to run the project" - the real server code path validates
      //the whole project first (see onRunProject() -> validateComponents())
      const report = await validateComponents(projectRootDir);
      expect(report).to.be.an("array").that.is.empty;

      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      //if the JS expression condition were not honored (e.g. always treated as false, or the
      //loop ran unboundedly) these directories would not match a 3-iteration while loop that
      //keeps only the last instance
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_0`))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_1`))).to.be.false;
      expect(fs.statSync(path.resolve(projectRootDir, `${while0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}_3`))).to.be.false;
    });
    it("should escalate the separator when a plain directory collides, even though while's trip count is unbounded upfront", async ()=>{
      //while has no fixed trip count at loop start (getTripCount is null for
      //it), so this exercises the prefix-scan fallback rather than exact
      //index enumeration
      await fs.ensureDir(path.resolve(projectRootDir, `${while0.name}_0`));
      await fs.outputFile(path.resolve(projectRootDir, `${while0.name}_0`, "not_a_component.txt"), "leave me alone");

      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();

      expect(fs.readFileSync(path.resolve(projectRootDir, `${while0.name}_0`, "not_a_component.txt"), "utf-8")).to.equal("leave me alone");
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}__0`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}__1`))).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${while0.name}__2`))).to.be.true;
    });
  });
  describe("#If records the result of its condition (which side it went to was not saved)", ()=>{
    /**
     * run a project with if0 whose then side is task0 and else side is task1
     * @param {string} condition - condition of if0
     * @returns {Promise<object>} - component JSON of if0 after the run
     */
    async function runIf(condition) {
      const if0 = await createNewComponent(projectRootDir, projectRootDir, "if", { x: 10, y: 10 });
      const task0 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      const task1 = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, if0.ID, "condition", condition);

      for (const task of [task0, task1]) {
        await updateComponentProperty(projectRootDir, task.ID, "script", scriptName);
        await fs.outputFile(path.join(projectRootDir, task.name, scriptName), scriptPwd);
      }
      await addLink(projectRootDir, if0.ID, task0.ID);
      await addLink(projectRootDir, if0.ID, task1.ID, true);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("finished");
      return fs.readJson(path.resolve(projectRootDir, if0.name, componentJsonFilename));
    }
    it("should write conditionResult true when it went to the then side", async ()=>{
      const if0Json = await runIf("true");
      expect(if0Json.state).to.equal("finished");
      expect(if0Json.conditionResult).to.equal(true);
    });
    it("should write conditionResult false when it went to the else side", async ()=>{
      const if0Json = await runIf("(()=>{return false})()");
      expect(if0Json.state).to.equal("finished");
      expect(if0Json.conditionResult).to.equal(false);
    });
    //a project run by a WHEEL which did not record conditionResult
    it("should evaluate a finished if without conditionResult again in a re-run", async ()=>{
      const if0Json = await runIf("(()=>{return false})()");
      delete if0Json.conditionResult;
      await fs.writeJson(path.resolve(projectRootDir, if0Json.name, componentJsonFilename), if0Json, { spaces: 4 });

      for (const name of ["task0", "task1"]) {
        const json = await fs.readJson(path.resolve(projectRootDir, name, componentJsonFilename));
        json.state = "not-started";
        await fs.writeJson(path.resolve(projectRootDir, name, componentJsonFilename), json, { spaces: 4 });
      }
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.equal("finished");
      expect((await fs.readJson(path.resolve(projectRootDir, "if0", componentJsonFilename))).conditionResult).to.equal(false);
      expect((await fs.readJson(path.resolve(projectRootDir, "task0", componentJsonFilename))).state).to.equal("not-started");
      expect((await fs.readJson(path.resolve(projectRootDir, "task1", componentJsonFilename))).state).to.equal("finished");
    });
  });
  describe("#Break", ()=>{
    let for0;
    let task0;
    let task1;
    let break0;
    beforeEach(async ()=>{
      for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 3);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      task0 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "task", { x: 10, y: 10 });
      task1 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await updateComponentProperty(projectRootDir, task1.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, for0.name, task0.name, scriptName), "echo task0 ${WHEEL_CURRENT_INDEX} >hoge");
      await fs.outputFile(path.join(projectRootDir, for0.name, task1.name, scriptName), "echo task1 ${WHEEL_CURRENT_INDEX} >hoge");
      break0 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "break", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, break0.ID, "condition", "WHEEL_CURRENT_INDEX == 2");
      await addLink(projectRootDir, task0.ID, break0.ID);
      await addLink(projectRootDir, break0.ID, task1.ID);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should run from 0 to 2 and task1 under for0_2 should not run", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_0`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.existsSync(path.resolve(projectRootDir, `${for0.name}_3`))).to.be.false;
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}`, task0.name, "hoge"), "utf-8")).to.equal("task0 2\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}`, task1.name, "hoge"), "utf-8")).to.equal("task1 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_0`, task0.name, "hoge"), "utf-8")).to.equal("task0 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_0`, task1.name, "hoge"), "utf-8")).to.equal("task1 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, task0.name, "hoge"), "utf-8")).to.equal("task0 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, task1.name, "hoge"), "utf-8")).to.equal("task1 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_2`, task0.name, "hoge"), "utf-8")).to.equal("task0 2\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_2`, task1.name, "hoge"), "utf-8")).to.equal("task1 1\n");

      for (const dir of ["for0_0", "for0_1"]) {
        const componentJsonContent = await fs.readJson(path.resolve(projectRootDir, dir, componentJsonFilename));
        const schema = {
          required: ["state"],
          properties: {
            state: { enum: ["finished"] }
          }
        };
        expect(ajv.validate(schema, componentJsonContent)).to.be.true;
        const task0JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task0.name, componentJsonFilename));
        expect(ajv.validate(schema, task0JsonContent)).to.be.true;
        const task1JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task1.name, componentJsonFilename));
        expect(ajv.validate(schema, task1JsonContent)).to.be.true;
      }
      for (const dir of ["for0", "for0_2"]) {
        const componentJsonContent = await fs.readJson(path.resolve(projectRootDir, dir, componentJsonFilename));
        const schema = {
          required: ["state"],
          properties: {
            state: { enum: ["finished"] }
          }
        };
        expect(ajv.validate(schema, componentJsonContent)).to.be.true;
        const task0JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task0.name, componentJsonFilename));
        expect(ajv.validate(schema, task0JsonContent)).to.be.true;
        const task1JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task1.name, componentJsonFilename));
        const schema2 = {
          required: ["state"],
          properties: {
            state: { enum: ["not-started"] }
          }
        };
        expect(ajv.validate(schema2, task1JsonContent)).to.be.true;
      }
    });
    it("should write conditionResult of break0 in each instance (whether the condition was met was not saved)", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");

      for (const [dir, expected] of [[`${for0.name}_0`, false], [`${for0.name}_1`, false], [`${for0.name}_2`, true]]) {
        const break0Json = await fs.readJson(path.resolve(projectRootDir, dir, break0.name, componentJsonFilename));
        expect(break0Json.conditionResult, dir).to.equal(expected);
      }
    });
  });
  describe("#Continue", ()=>{
    let for0;
    let task0;
    let task1;
    let continue0;
    beforeEach(async ()=>{
      for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 3);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      task0 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "task", { x: 10, y: 10 });
      task1 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await updateComponentProperty(projectRootDir, task1.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, for0.name, task0.name, scriptName), "echo task0 ${WHEEL_CURRENT_INDEX} >hoge");
      await fs.outputFile(path.join(projectRootDir, for0.name, task1.name, scriptName), "echo task1 ${WHEEL_CURRENT_INDEX} >hoge");
      continue0 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "continue", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, continue0.ID, "condition", "WHEEL_CURRENT_INDEX == 2");
      await addLink(projectRootDir, task0.ID, continue0.ID);
      await addLink(projectRootDir, continue0.ID, task1.ID);
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should run from 0 to 3 but task1 should be skipped when index=2", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_0`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_1`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_2`)).isDirectory()).to.be.true;
      expect(fs.statSync(path.resolve(projectRootDir, `${for0.name}_3`)).isDirectory()).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}`, task0.name, "hoge"), "utf-8")).to.equal("task0 3\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}`, task1.name, "hoge"), "utf-8")).to.equal("task1 3\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_0`, task0.name, "hoge"), "utf-8")).to.equal("task0 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_0`, task1.name, "hoge"), "utf-8")).to.equal("task1 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, task0.name, "hoge"), "utf-8")).to.equal("task0 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, task1.name, "hoge"), "utf-8")).to.equal("task1 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_2`, task0.name, "hoge"), "utf-8")).to.equal("task0 2\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_2`, task1.name, "hoge"), "utf-8")).to.equal("task1 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_3`, task0.name, "hoge"), "utf-8")).to.equal("task0 3\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_3`, task1.name, "hoge"), "utf-8")).to.equal("task1 3\n");

      for (const dir of ["for0", "for0_0", "for0_1", "for0_2", "for0_3"]) {
        const componentJsonContent = await fs.readJson(path.resolve(projectRootDir, dir, componentJsonFilename));
        const schema = {
          required: ["state"],
          properties: {
            state: { enum: ["finished"] }
          }
        };
        expect(ajv.validate(schema, componentJsonContent)).to.be.true;
        const task0JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task0.name, componentJsonFilename));
        expect(ajv.validate(schema, task0JsonContent)).to.be.true;
      }
      for (const dir of ["for0", "for0_0", "for0_1", "for0_3"]) {
        const task1JsonContent = await fs.readJson(path.resolve(projectRootDir, dir, task1.name, componentJsonFilename));
        const schema = {
          required: ["state"],
          properties: {
            state: { enum: ["finished"] }
          }
        };
        expect(ajv.validate(schema, task1JsonContent)).to.be.true;
      }
      const task1JsonContent = await fs.readJson(path.resolve(projectRootDir, "for0_2", task1.name, componentJsonFilename));
      const schema = {
        required: ["state"],
        properties: {
          state: { enum: ["not-started"] }
        }
      };
      expect(ajv.validate(schema, task1JsonContent)).to.be.true;
    });
  });

  describe("[reproduction test] root workflow has only source and connected for loop", ()=>{
    let task0;
    let for0;
    let source0;
    beforeEach(async ()=>{
      source0 = await createNewComponent(projectRootDir, projectRootDir, "source", { x: 10, y: 10 });
      await renameOutputFile(projectRootDir, source0.ID, 0, "foo");

      for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      await addInputFile(projectRootDir, for0.ID, "foo");

      task0 = await createNewComponent(projectRootDir, path.join(projectRootDir, for0.name), "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await addInputFile(projectRootDir, task0.ID, "foo");
      await fs.outputFile(path.join(projectRootDir, for0.name, task0.name, scriptName), "echo hoge ${WHEEL_CURRENT_INDEX} > hoge");

      await addFileLink(projectRootDir, source0.ID, "foo", for0.ID, "foo");
      await addFileLink(projectRootDir, for0.ID, "foo", task0.ID, "foo");

      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should run task0", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      expect(fs.readFileSync(path.resolve(projectRootDir, for0.name, task0.name, "hoge"), "utf-8")).to.equal("hoge 2\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_0`, task0.name, "hoge"), "utf-8")).to.equal("hoge 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_1`, task0.name, "hoge"), "utf-8")).to.equal("hoge 1\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, `${for0.name}_2`, task0.name, "hoge"), "utf-8")).to.equal("hoge 2\n");
    });
  });
  describe("[reproduction test] task with sub directory in a for loop", ()=>{
    beforeEach(async ()=>{
      const for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
      const task0 = await createNewComponent(projectRootDir, path.join(projectRootDir, "for0"), "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, "for0", "task0", scriptName), scriptPwd);
      await fs.mkdir(path.join(projectRootDir, "for0", "task0", "empty_dir"));
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should run and successfully finished", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      await wait();
      const for0Json = await fs.readJson(path.resolve(projectRootDir, "for0", componentJsonFilename));
      const schema = {
        required: ["state"],
        properties: {
          state: { enum: ["finished"] }
        }
      };
      expect(ajv.validate(schema, for0Json)).to.be.true;
      const for0Task0Json = await fs.readJson(path.resolve(projectRootDir, "for0_0", "task0", componentJsonFilename));
      expect(ajv.validate(schema, for0Task0Json)).to.be.true;
      const for1Task0Json = await fs.readJson(path.resolve(projectRootDir, "for0_1", "task0", componentJsonFilename));
      expect(ajv.validate(schema, for1Task0Json)).to.be.true;
      const for2Task0Json = await fs.readJson(path.resolve(projectRootDir, "for0_2", "task0", componentJsonFilename));
      expect(ajv.validate(schema, for2Task0Json)).to.be.true;
      const forTask0Json = await fs.readJson(path.resolve(projectRootDir, "for0", "task0", componentJsonFilename));
      expect(ajv.validate(schema, forTask0Json)).to.be.true;
    });
  });
  describe("[reproduction test] PS in loop", ()=>{
    let for0;
    let PS0;
    let task0;
    beforeEach(async ()=>{
      for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
      await updateComponentProperty(projectRootDir, for0.ID, "end", 3);
      await updateComponentProperty(projectRootDir, for0.ID, "step", 1);

      PS0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, for0.name), "PS", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, PS0.ID, "parameterFile", "input.txt.json");
      await fs.outputFile(path.join(projectRootDir, for0.name, PS0.name, "input.txt"), "%%KEYWORD1%%");
      const parameterSetting = {
        version: 2,
        target_file: "input.txt",
        target_param: [
          {
            target: "hoge",
            keyword: "KEYWORD1",
            type: "integer",
            min: 1,
            max: 3,
            step: 1,
            list: ""
          }
        ]
      };
      await fs.writeJson(path.join(projectRootDir, for0.name, PS0.name, "input.txt.json"), parameterSetting, { spaces: 4 });

      task0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, for0.name, PS0.name), "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
      await fs.outputFile(path.join(projectRootDir, for0.name, PS0.name, task0.name, scriptName), "if [ ${WHEEL_CURRENT_INDEX} -eq 0 ];then echo hoge ${WHEEL_CURRENT_INDEX} > hoge;fi");

      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should run project and successfully finish", async ()=>{
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP.start()).to.be.equal("finished");
      const for0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, componentJsonFilename));
      const schema = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 4,
            maximum: 4
          },
          numTotal: {
            type: "integer",
            minimum: 4,
            maximum: 4
          }
        }
      };
      expect(ajv.validate(schema, for0Json)).to.be.true;
      const ps0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, PS0.name, componentJsonFilename));
      const schema2 = {
        properties: {
          numFinishd: {
            type: "integer",
            minimum: 3,
            maximum: 3
          },
          numTotal: {
            type: "integer",
            minimum: 3,
            maximum: 3
          }
        }
      };
      expect(ajv.validate(schema2, ps0Json)).to.be.true;
      const ps0Keyword1Task0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, "PS0_KEYWORD1_1", task0.name, componentJsonFilename));
      const schema3 = {
        properties: {
          state: {
            type: "string",
            pattern: "^finished$"
          }
        }
      };
      expect(ajv.validate(schema3, ps0Keyword1Task0Json)).to.be.true;
      const ps0Keyword2Task0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, "PS0_KEYWORD1_2", task0.name, componentJsonFilename));
      expect(ajv.validate(schema3, ps0Keyword2Task0Json)).to.be.true;
      const ps0Keyword3Task0Json = await fs.readJson(path.resolve(projectRootDir, for0.name, "PS0_KEYWORD1_3", task0.name, componentJsonFilename));
      expect(ajv.validate(schema3, ps0Keyword3Task0Json)).to.be.true;
      expect(fs.readFileSync(path.resolve(projectRootDir, "for0_0", "PS0_KEYWORD1_1", task0.name, "hoge"), "utf-8")).to.equal("hoge 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, "for0_0", "PS0_KEYWORD1_2", task0.name, "hoge"), "utf-8")).to.equal("hoge 0\n");
      expect(fs.readFileSync(path.resolve(projectRootDir, "for0_0", "PS0_KEYWORD1_3", task0.name, "hoge"), "utf-8")).to.equal("hoge 0\n");
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "PS0_KEYWORD1_1", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "PS0_KEYWORD1_2", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "PS0_KEYWORD1_3", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "PS0_KEYWORD1_1", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "PS0_KEYWORD1_2", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "PS0_KEYWORD1_3", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_3", "PS0_KEYWORD1_1", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_3", "PS0_KEYWORD1_2", task0.name, "hoge"))).to.be.false;
      expect(fs.existsSync(path.resolve(projectRootDir, "for0_3", "PS0_KEYWORD1_3", task0.name, "hoge"))).to.be.false;
    });
  });
  describe("skipCopy functionality", ()=>{
    describe("for component with skipCopy", ()=>{
      let for0;
      let task0;
      beforeEach(async ()=>{
        for0 = await createNewComponent(projectRootDir, projectRootDir, "for", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, for0.ID, "start", 0);
        await updateComponentProperty(projectRootDir, for0.ID, "end", 2);
        await updateComponentProperty(projectRootDir, for0.ID, "step", 1);
        await updateComponentProperty(projectRootDir, for0.ID, "skipCopy", ["skip_this.txt", "skip_dir"]);

        task0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, for0.name), "task", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
        await fs.outputFile(path.join(projectRootDir, for0.name, task0.name, scriptName), scriptPwd);
        await fs.outputFile(path.join(projectRootDir, for0.name, "keep_this.txt"), "keep");
        await fs.outputFile(path.join(projectRootDir, for0.name, "skip_this.txt"), "skip");
        await fs.outputFile(path.join(projectRootDir, for0.name, "skip_dir", "file.txt"), "skip dir content");

        projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      });
      it("should skip specified files and directories during loop copy", async ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP.start()).to.be.equal("finished");

        //Check that keep_this.txt is copied to all instances
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_0", "keep_this.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "keep_this.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "keep_this.txt"))).to.be.true;

        //Check that skip_this.txt is NOT copied from template to instances
        expect(fs.existsSync(path.resolve(projectRootDir, for0.name, "skip_this.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_0", "skip_this.txt"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "skip_this.txt"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "skip_this.txt"))).to.be.false;

        //Check that skip_dir is NOT copied
        expect(fs.existsSync(path.resolve(projectRootDir, for0.name, "skip_dir"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_0", "skip_dir"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_1", "skip_dir"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "for0_2", "skip_dir"))).to.be.false;
      });
    });
    //skipCopy did not work for a file in a lower component: a name without "/" matches at any level, as in .gitignore
    describe("while component with skipCopy of a file in a lower component", ()=>{
      let while0;
      let task0;
      beforeEach(async ()=>{
        while0 = await createNewComponent(projectRootDir, projectRootDir, "while", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, while0.ID, "condition", "WHEEL_CURRENT_INDEX < 3");
        await updateComponentProperty(projectRootDir, while0.ID, "skipCopy", ["text.txt", "*.log", "task0/sub/skipped.dat"]);
        task0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, while0.name), "task", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
        await fs.outputFile(path.join(projectRootDir, while0.name, task0.name, scriptName),
          `${scriptHeader}\necho "loop=\${WHEEL_CURRENT_INDEX}" >> text.txt\necho log >> run.log\nmkdir -p sub\necho data >> sub/skipped.dat\necho data >> sub/kept.dat\n`);
        projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      });
      it("should not copy the files which match the patterns in the lower component", async ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP.start()).to.be.equal("finished");
        const last = path.resolve(projectRootDir, `${while0.name}_2`, task0.name);
        expect(await fs.readFile(path.join(last, "text.txt"), "utf-8")).to.equal("loop=2\n");
        expect(await fs.readFile(path.join(last, "run.log"), "utf-8")).to.equal("log\n");
        expect(await fs.readFile(path.join(last, "sub", "skipped.dat"), "utf-8")).to.equal("data\n");
        //a file which does not match is copied from the previous trip
        expect(await fs.readFile(path.join(last, "sub", "kept.dat"), "utf-8")).to.equal("data\ndata\ndata\n");
      });
    });
    describe("foreach component with skipCopy glob pattern", ()=>{
      let foreach0;
      let task0;
      beforeEach(async ()=>{
        foreach0 = await createNewComponent(projectRootDir, projectRootDir, "foreach", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, foreach0.ID, "indexList", ["a", "b", "c"]);
        await updateComponentProperty(projectRootDir, foreach0.ID, "skipCopy", ["*.log", "temp_*"]);

        task0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, foreach0.name), "task", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
        await fs.outputFile(path.join(projectRootDir, foreach0.name, task0.name, scriptName), scriptPwd);
        await fs.outputFile(path.join(projectRootDir, foreach0.name, "data.txt"), "data");
        await fs.outputFile(path.join(projectRootDir, foreach0.name, "output.log"), "log content");
        await fs.outputFile(path.join(projectRootDir, foreach0.name, "temp_file.dat"), "temp data");
        await fs.outputFile(path.join(projectRootDir, foreach0.name, "temp_dir", "info.txt"), "temp info");

        projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      });
      it("should skip files matching glob patterns during loop copy", async ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP.start()).to.be.equal("finished");

        //Check that data.txt is copied
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_a", "data.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_b", "data.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_c", "data.txt"))).to.be.true;

        //Check that *.log files are NOT copied
        expect(fs.existsSync(path.resolve(projectRootDir, foreach0.name, "output.log"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_a", "output.log"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_b", "output.log"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_c", "output.log"))).to.be.false;

        //Check that temp_* files and directories are NOT copied
        expect(fs.existsSync(path.resolve(projectRootDir, foreach0.name, "temp_file.dat"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_a", "temp_file.dat"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_b", "temp_file.dat"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_c", "temp_file.dat"))).to.be.false;

        expect(fs.existsSync(path.resolve(projectRootDir, foreach0.name, "temp_dir"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_a", "temp_dir"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_b", "temp_dir"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "foreach0_c", "temp_dir"))).to.be.false;
      });
    });
    describe("while component with skipCopy", ()=>{
      let while0;
      let task0;
      beforeEach(async ()=>{
        while0 = await createNewComponent(projectRootDir, projectRootDir, "while", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, while0.ID, "condition", "WHEEL_CURRENT_INDEX < 2");
        await updateComponentProperty(projectRootDir, while0.ID, "skipCopy", ["cache.dat"]);

        task0 = await createNewComponent(projectRootDir, path.resolve(projectRootDir, while0.name), "task", { x: 10, y: 10 });
        await updateComponentProperty(projectRootDir, task0.ID, "script", scriptName);
        await fs.outputFile(path.join(projectRootDir, while0.name, task0.name, scriptName), scriptPwd);
        await fs.outputFile(path.join(projectRootDir, while0.name, "config.txt"), "config");
        await fs.outputFile(path.join(projectRootDir, while0.name, "cache.dat"), "cache data");

        projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      });
      it("should skip specified files during while loop copy", async ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP.start()).to.be.equal("finished");

        //Check that config.txt is copied
        expect(fs.existsSync(path.resolve(projectRootDir, "while0_0", "config.txt"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "while0_1", "config.txt"))).to.be.true;

        //Check that cache.dat is NOT copied
        expect(fs.existsSync(path.resolve(projectRootDir, while0.name, "cache.dat"))).to.be.true;
        expect(fs.existsSync(path.resolve(projectRootDir, "while0_0", "cache.dat"))).to.be.false;
        expect(fs.existsSync(path.resolve(projectRootDir, "while0_1", "cache.dat"))).to.be.false;
      });
    });
  });
  describe("#_warnMissingInputFiles", ()=>{
    let task;
    let emitAllStub;
    beforeEach(async ()=>{
      emitAllStub = sinon.stub(_internal, "emitAll").resolves();
      task = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    afterEach(()=>{
      sinon.restore();
    });
    it("should emit showMessage when non-mandatory inputFile is missing", async ()=>{
      await addInputFile(projectRootDir, task.ID, "missing.txt");
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedTask);
      expect(emitAllStub).to.have.been.calledOnce;
      expect(emitAllStub).to.have.been.calledWith(projectRootDir, "showMessage", sinon.match(/missing\.txt/));
    });
    it("should not emit showMessage when non-mandatory inputFile exists", async ()=>{
      await addInputFile(projectRootDir, task.ID, "present.txt");
      await fs.outputFile(path.resolve(projectRootDir, task.name, "present.txt"), "content");
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedTask);
      expect(emitAllStub).to.not.have.been.called;
    });
    it("should not emit showMessage for mandatory inputFile even if missing", async ()=>{
      await addInputFile(projectRootDir, task.ID, "mandatory.txt");
      await toggleInputFileMandatory(projectRootDir, task.ID, 0, true);
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedTask);
      expect(emitAllStub).to.not.have.been.called;
    });
    it("should do nothing when component has no inputFiles", async ()=>{
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      updatedTask.inputFiles = null;
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedTask);
      expect(emitAllStub).to.not.have.been.called;
    });
    it("should emit showMessage for each missing non-mandatory inputFile", async ()=>{
      await addInputFile(projectRootDir, task.ID, "fileA.txt");
      await addInputFile(projectRootDir, task.ID, "fileB.txt");
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedTask);
      expect(emitAllStub).to.have.been.calledTwice;
      expect(emitAllStub).to.have.been.calledWith(projectRootDir, "showMessage", sinon.match(/fileA\.txt/));
      expect(emitAllStub).to.have.been.calledWith(projectRootDir, "showMessage", sinon.match(/fileB\.txt/));
    });
    //hpciss/hpcisstar have a non-local host but receive inputFiles in their local
    //componentDir (never the remote working dir) - these prove the check looks in
    //the right place for them despite isLocal(component) being false. No real
    //remote host connection is needed: with the fix, remotehostID/ssh are never
    //computed for these types, so an unreachable host name is fine.
    it("should not emit showMessage for hpciss component when inputFile exists locally despite non-local host", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 30, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpciss.ID, "present.txt");
      await fs.outputFile(path.resolve(projectRootDir, hpciss.name, "present.txt"), "content");
      const updatedHpciss = await fs.readJson(path.resolve(projectRootDir, hpciss.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedHpciss);
      expect(emitAllStub).to.not.have.been.called;
    });
    it("should not emit showMessage for hpcisstar component when inputFile exists locally despite non-local host", async ()=>{
      const hpcisstar = await createNewComponent(projectRootDir, projectRootDir, "hpcisstar", { x: 30, y: 20 });
      await updateComponentProperty(projectRootDir, hpcisstar.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpcisstar.ID, "present.txt");
      await fs.outputFile(path.resolve(projectRootDir, hpcisstar.name, "present.txt"), "content");
      const updatedHpcisstar = await fs.readJson(path.resolve(projectRootDir, hpcisstar.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedHpcisstar);
      expect(emitAllStub).to.not.have.been.called;
    });
    it("should still emit showMessage for hpciss component when inputFile is genuinely missing locally", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 40, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpciss.ID, "missing.txt");
      const updatedHpciss = await fs.readJson(path.resolve(projectRootDir, hpciss.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      await DP._warnMissingInputFiles(updatedHpciss);
      expect(emitAllStub).to.have.been.calledOnce;
      expect(emitAllStub).to.have.been.calledWith(projectRootDir, "showMessage", sinon.match(/missing\.txt/));
    });
  });

  //reproduction: a stale component-state update that arrives after
  //the project has already been torn down (eventEmitters.delete(projectRootDir) already ran,
  //e.g. via a late-resolving job-status poll or remote command) must not crash - there is
  //simply no one left to notify.
  //cleanupFlag is a number (0: remove files, 1: keep files, 2: same as parent)
  describe("cleanupFlag of the workflow (\"same as parent\" did not inherit \"remove files\" of the parent)", ()=>{
    /**
     * dispatcher of the root workflow whose cleanupFlag is the given value
     * @param {number} cleanupFlag - cleanupFlag of the root workflow
     * @returns {Promise<object>} - dispatcher after _asyncInit
     */
    async function dispatcherWith(cleanupFlag) {
      await updateComponentProperty(projectRootDir, rootWF.ID, "cleanupFlag", cleanupFlag);
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      DP.doCleanup = "inherited";
      await DP._asyncInit();
      return DP;
    }
    it("should remove files when cleanupFlag is 0 (remove files)", async ()=>{
      expect((await dispatcherWith(0)).doCleanup).to.be.true;
    });
    it("should keep files when cleanupFlag is 1 (keep files)", async ()=>{
      expect((await dispatcherWith(1)).doCleanup).to.be.false;
    });
    it("should keep the value given by the parent when cleanupFlag is 2 (same as parent)", async ()=>{
      expect((await dispatcherWith(2)).doCleanup).to.equal("inherited");
    });
    it("should give its own value to the dispatcher of a sub workflow", async ()=>{
      const workflow0 = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, workflow0.ID, "cleanupFlag", 2);
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      DP.doCleanup = true;
      let childDoCleanup;
      sinon.stub(Dispatcher.prototype, "start").callsFake(async function () {
        await this._asyncInit();
        childDoCleanup = this.doCleanup;
        return "finished";
      });

      try {
        const updated = await fs.readJson(path.resolve(projectRootDir, workflow0.name, componentJsonFilename));
        await DP._delegate(updated, false);
      } finally {
        sinon.restore();
      }
      expect(childDoCleanup).to.be.true;
    });
  });

  describe("#_setComponentState after the project is torn down", ()=>{
    it("should not throw when eventEmitters has no entry for the project (project already torn down)", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      eventEmitters.delete(projectRootDir); //simulate: project already torn down

      await DP._setComponentState(rootWF, "running");
      expect(rootWF.state).to.equal("running");
    });
  });

  //reproduction: same class of bug as the #_setComponentState one above (unguarded
  //eventEmitters.emit()), found by auditing the rest of this file after confirming a live
  //"TypeError: Cannot read properties of undefined (reading 'emit')" crash from _dispatchTask on
  //real Fugaku hardware while investigating an error on restart in the Genkai OoD environment
  //(a late-resolving task dispatch racing project teardown). _delegate and
  //_viewerHandler have the identical unguarded pattern.
  describe("#_dispatchTask after the project is torn down", ()=>{
    let task;
    beforeEach(async ()=>{
      task = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      await updateComponentProperty(projectRootDir, task.ID, "script", scriptName);
      await fs.outputFile(path.resolve(projectRootDir, task.name, scriptName), `${scriptHeader}\n${pwdCmd}\n${exit(0)}`);
    });

    it("should not throw when eventEmitters has no entry for the project (project already torn down)", async ()=>{
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      await DP._asyncInit();
      eventEmitters.delete(projectRootDir); //simulate: project already torn down

      await expect(DP._dispatchTask(updatedTask)).to.not.be.rejected;
    });
  });

  describe("#_delegate after the project is torn down", ()=>{
    let subWorkflow;
    beforeEach(async ()=>{
      subWorkflow = await createNewComponent(projectRootDir, projectRootDir, "workflow", { x: 10, y: 10 });
    });

    it("should not throw when eventEmitters has no entry for the project (project already torn down)", async ()=>{
      const updatedSubWorkflow = await fs.readJson(path.resolve(projectRootDir, subWorkflow.name, componentJsonFilename));
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      eventEmitters.delete(projectRootDir); //simulate: project already torn down

      await expect(DP._delegate(updatedSubWorkflow, false)).to.not.be.rejected;
      expect(updatedSubWorkflow.state).to.equal("finished");
    });
  });

  describe("#_viewerHandler after the project is torn down", ()=>{
    it("should not throw when eventEmitters has no entry for the project (project already torn down)", async ()=>{
      const viewer = await createNewComponent(projectRootDir, projectRootDir, "viewer", { x: 10, y: 10 });
      const updatedViewer = await fs.readJson(path.resolve(projectRootDir, viewer.name, componentJsonFilename));
      updatedViewer.files = [];
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      eventEmitters.delete(projectRootDir); //simulate: project already torn down

      await expect(DP._viewerHandler(updatedViewer)).to.not.be.rejected;
    });
    it("should skip a file whose type is not known (e.g. a text file)", async ()=>{
      const viewer = await createNewComponent(projectRootDir, projectRootDir, "viewer", { x: 10, y: 10 });
      const updatedViewer = await fs.readJson(path.resolve(projectRootDir, viewer.name, componentJsonFilename));
      const textFile = path.resolve(projectRootDir, viewer.name, "a.txt");
      await fs.outputFile(textFile, "text\n");
      updatedViewer.files = [{ dst: textFile }];
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      await expect(DP._viewerHandler(updatedViewer)).to.not.be.rejected;
      expect(updatedViewer.state).to.equal("finished");
    });
  });

  describe("#_hasDisabledDependency", ()=>{
    //a component whose files come only from the parent and from disabled components which do not
    //depend on anything else, is skipped as a component which depends on disabled components
    it("should be true if every input file comes from the parent or from disabled components", async ()=>{
      const projJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projJson.componentPath, {}, "");
      const components = {
        disabled0: { ID: "disabled0", disable: true, previous: [], inputFiles: [{ name: "a", src: [{ srcNode: "disabled1" }] }] },
        disabled1: { ID: "disabled1", disable: true, previous: ["disabled2"], inputFiles: [] },
        disabled2: { ID: "disabled2", parent: "parent", disable: true, previous: [], inputFiles: [{ name: "b", src: [{ srcNode: "parent" }] }] }
      };
      sinon.stub(DP, "_getComponent").callsFake(async (ID)=>{
        return components[ID];
      });
      const target = { ID: "target", parent: "parent", previous: [], inputFiles: [{ name: "c", src: [{ srcNode: "parent" }, { srcNode: "disabled0" }] }] };
      expect(await DP._hasDisabledDependency(target)).to.be.true;
      components.disabled1.disable = false;
      expect(await DP._hasDisabledDependency(target)).to.be.false;
    });
  });

  //reproduction: start()'s promise must record that it settled via an
  //external stop (pause()/remove(), e.g. from stopProject()) rather than natural completion,
  //so callers (runProject()) can tell not to also run their own teardown - racing that
  //teardown disconnected SSH out from under stopProject()'s still-in-flight nested job
  //cancellation (the cancel failed with "ssh instance is not registered").
  describe("#start stoppedExternally flag", ()=>{
    it("should set stoppedExternally and resolve when stopped via remove() (what stopProject() actually calls) before any component is dispatched", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      const startPromise = DP.start();
      await DP.remove();
      const state = await startPromise;
      expect(DP.stoppedExternally).to.be.true;
      //the state is decided from the direct children, and stopped is not used for workflows
      //(runProject() makes the project stopped if the root workflow is not finished). this
      //project has no children, so it is finished
      expect(state).to.equal("finished");
    });

    it("should NOT set stoppedExternally when the dispatcher finishes naturally", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP.start();
      expect(DP.stoppedExternally).to.not.be.true;
    });

    //reproduction: pause() alone (as opposed to remove(), which
    //stopProject() calls) must NOT set stoppedExternally - _jumpHandler's "break" handling
    //calls pause() directly as part of a normal, successful in-workflow loop exit, which is
    //not an external stop and must not be reported as "stopped" (see the #Break tests, which
    //this would otherwise break: a break-terminated loop's own state must still be "finished").
    it("should NOT set stoppedExternally when only pause() (not remove()) is called", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      const startPromise = DP.start();
      await DP.pause();
      const state = await startPromise;
      expect(DP.stoppedExternally).to.not.be.true;
      expect(state).to.equal("finished");
    });
  });

  //reproduction: _getState() never returned "stopped", the documented
  //state for an externally-stopped project (documentMD/user_guide/_reference/3_workflow_screen/
  //1_graphview.md), even though start()'s onStop handler sets stoppedExternally
  //specifically to record this case. Currently masked at the whole-project level
  //because onStopProject() unconditionally force-overwrites the project state to "stopped"
  //afterward - but runProject() also writes _getState()'s (wrong) return value straight to the
  //root workflow component's own cmp.wheel.json, so that component's own recorded state was
  //still wrong ("finished"/"failed"/"unknown") even though the project overall correctly showed
  //"stopped".
  describe("#_getState", ()=>{
    it("should return 'stopped' when the dispatcher was stopped externally and no component failed or is unknown", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      DP.stoppedExternally = true;
      expect(DP._getState()).to.equal("stopped");
    });

    //an earlier fix (prj.wheel.json was git-added after a failure) already established that a task-failure-triggered project abort must report
    //"failed", not "stopped" - the "taskStateChanged" listener in handlers/projectController.js
    //aborts the rest of the project by calling stopProject(projectRootDir, task.state), which
    //sets hasFailedComponent/hasUnknownComponent (via setStateFlag()) *before* remove() runs -
    //so stoppedExternally being true here must NOT override that more specific outcome.
    it("should still return 'failed'/'unknown' even when stopped externally, if a component failed or is unknown", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP1 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      DP1.stoppedExternally = true;
      DP1.hasFailedComponent = true;
      expect(DP1._getState()).to.equal("failed");

      const DP2 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      DP2.stoppedExternally = true;
      DP2.hasUnknownComponent = true;
      expect(DP2._getState()).to.equal("unknown");
    });

    it("should still return 'unknown'/'failed'/'finished' as before when not stopped externally", async ()=>{
      const projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP1 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(DP1._getState()).to.equal("finished");

      const DP2 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      DP2.hasFailedComponent = true;
      expect(DP2._getState()).to.equal("failed");

      const DP3 = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      DP3.hasUnknownComponent = true;
      expect(DP3._getState()).to.equal("unknown");
    });
  });

  describe("#_checkMandatoryInputFilesExist", ()=>{
    let task;
    beforeEach(async ()=>{
      task = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 10, y: 10 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });
    it("should return true when component has no inputFiles", async ()=>{
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      updatedTask.inputFiles = null;
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedTask)).to.be.true;
    });
    it("should return true when non-mandatory inputFile is missing", async ()=>{
      await addInputFile(projectRootDir, task.ID, "missing.txt");
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedTask)).to.be.true;
    });
    it("should return false when mandatory inputFile is missing", async ()=>{
      await addInputFile(projectRootDir, task.ID, "missing.txt");
      await toggleInputFileMandatory(projectRootDir, task.ID, 0, true);
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedTask)).to.be.false;
    });
    it("should return true when mandatory inputFile exists", async ()=>{
      await addInputFile(projectRootDir, task.ID, "present.txt");
      await toggleInputFileMandatory(projectRootDir, task.ID, 0, true);
      await fs.outputFile(path.resolve(projectRootDir, task.name, "present.txt"), "content");
      const updatedTask = await fs.readJson(path.resolve(projectRootDir, task.name, componentJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedTask)).to.be.true;
    });
    //same rationale as the #_warnMissingInputFiles hpciss/hpcisstar cases above -
    //no real remote host connection needed, the fix skips remotehostID/ssh entirely
    //for these types.
    it("should return true for hpciss component when mandatory inputFile exists locally despite non-local host", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 30, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpciss.ID, "present.txt");
      await toggleInputFileMandatory(projectRootDir, hpciss.ID, 0, true);
      await fs.outputFile(path.resolve(projectRootDir, hpciss.name, "present.txt"), "content");
      const updatedHpciss = await fs.readJson(path.resolve(projectRootDir, hpciss.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedHpciss)).to.be.true;
    });
    it("should return true for hpcisstar component when mandatory inputFile exists locally despite non-local host", async ()=>{
      const hpcisstar = await createNewComponent(projectRootDir, projectRootDir, "hpcisstar", { x: 30, y: 20 });
      await updateComponentProperty(projectRootDir, hpcisstar.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpcisstar.ID, "present.txt");
      await toggleInputFileMandatory(projectRootDir, hpcisstar.ID, 0, true);
      await fs.outputFile(path.resolve(projectRootDir, hpcisstar.name, "present.txt"), "content");
      const updatedHpcisstar = await fs.readJson(path.resolve(projectRootDir, hpcisstar.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedHpcisstar)).to.be.true;
    });
    it("should still return false for hpciss component when mandatory inputFile is genuinely missing locally", async ()=>{
      const hpciss = await createNewComponent(projectRootDir, projectRootDir, "hpciss", { x: 40, y: 10 });
      await updateComponentProperty(projectRootDir, hpciss.ID, "host", "fake-remote-host");
      await addInputFile(projectRootDir, hpciss.ID, "missing.txt");
      await toggleInputFileMandatory(projectRootDir, hpciss.ID, 0, true);
      const updatedHpciss = await fs.readJson(path.resolve(projectRootDir, hpciss.name, componentJsonFilename));
      const updatedProjectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", updatedProjectJson.componentPath, {}, "");
      expect(await DP._checkMandatoryInputFilesExist(updatedHpciss)).to.be.false;
    });
  });

  describe("#_getInputFiles mandatory-aware error handling", ()=>{
    let previous;
    let next;
    let ensureSymlinkStub;

    beforeEach(async ()=>{
      previous = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
      next = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 100, y: 0 });
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });

    afterEach(()=>{
      if (ensureSymlinkStub) {
        ensureSymlinkStub.restore();
        ensureSymlinkStub = null;
      }
    });

    it("should succeed when all mandatory inputFiles are delivered", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "out.txt");
      await addInputFile(projectRootDir, next.ID, "out.txt");
      await toggleInputFileMandatory(projectRootDir, next.ID, 0, true);
      await addFileLink(projectRootDir, previous.ID, "out.txt", next.ID, "out.txt");
      const srcFile = path.resolve(projectRootDir, previous.name, "out.txt");
      await fs.outputFile(srcFile, "content");
      const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      await DP._getInputFiles(updatedNext);
      const delivered = path.resolve(projectRootDir, next.name, "out.txt");
      expect(await fs.pathExists(delivered)).to.be.true;
    });

    it("should not throw when non-mandatory inputFile delivery fails", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "out.txt");
      await addInputFile(projectRootDir, next.ID, "out.txt");
      await addFileLink(projectRootDir, previous.ID, "out.txt", next.ID, "out.txt");
      const srcFile = path.resolve(projectRootDir, previous.name, "out.txt");
      await fs.outputFile(srcFile, "content");
      const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      //Stub ensureSymlink to force delivery failure without corrupting the component directory
      ensureSymlinkStub = sinon.stub(deliverFileInternal.fs, "ensureSymlink").rejects(new Error("forced delivery failure"));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      //non-mandatory (default): should NOT throw
      await DP._getInputFiles(updatedNext);
    });

    it("should throw when mandatory inputFile delivery fails", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "out.txt");
      await addInputFile(projectRootDir, next.ID, "out.txt");
      await toggleInputFileMandatory(projectRootDir, next.ID, 0, true);
      await addFileLink(projectRootDir, previous.ID, "out.txt", next.ID, "out.txt");
      const srcFile = path.resolve(projectRootDir, previous.name, "out.txt");
      await fs.outputFile(srcFile, "content");
      const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      //Stub ensureSymlink to force delivery failure without corrupting the component directory
      ensureSymlinkStub = sinon.stub(deliverFileInternal.fs, "ensureSymlink").rejects(new Error("forced delivery failure"));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      //mandatory: should throw
      await expect(DP._getInputFiles(updatedNext)).to.be.rejectedWith(/mandatory inputFile transfer failed/);
    });

    it("should throw only due to mandatory failures when both mandatory and non-mandatory deliveries fail", async ()=>{
      await addOutputFile(projectRootDir, previous.ID, "mand.txt");
      await addOutputFile(projectRootDir, previous.ID, "opt.txt");
      await addInputFile(projectRootDir, next.ID, "mand.txt");
      await addInputFile(projectRootDir, next.ID, "opt.txt");
      await toggleInputFileMandatory(projectRootDir, next.ID, 0, true);
      await addFileLink(projectRootDir, previous.ID, "mand.txt", next.ID, "mand.txt");
      await addFileLink(projectRootDir, previous.ID, "opt.txt", next.ID, "opt.txt");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "mand.txt"), "mandatory content");
      await fs.outputFile(path.resolve(projectRootDir, previous.name, "opt.txt"), "optional content");
      const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
      //Stub ensureSymlink to force both deliveries to fail
      ensureSymlinkStub = sinon.stub(deliverFileInternal.fs, "ensureSymlink").rejects(new Error("forced delivery failure"));
      const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      //Should throw (because mandatory failed), not silent
      await expect(DP._getInputFiles(updatedNext)).to.be.rejectedWith(/mandatory inputFile transfer failed/);
    });
  });

  describe("stage-out stuck resume (issue: stage-out failure used to hang the dispatcher forever)", ()=>{
    let previous;
    let next;

    beforeEach(async ()=>{
      previous = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
      next = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 100, y: 0 });
      await addOutputFile(projectRootDir, previous.ID, "out.txt");
      await addInputFile(projectRootDir, next.ID, "out.txt");
      await addFileLink(projectRootDir, previous.ID, "out.txt", next.ID, "out.txt");
      projectJson = await fs.readJson(path.resolve(projectRootDir, projectJsonFilename));
    });

    describe("_isStuckStageOut / _isReady", ()=>{
      it("never treats a stuck-stage-out predecessor as ready for a downstream component that needs its actual output file, regardless of the mandatory flag (issue: downstream must not start before the file arrives)", async ()=>{
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(DP._isStuckStageOut(await DP._getComponent(previous.ID))).to.be.true;
        expect(await DP._isReady(updatedNext)).to.be.false;
      });

      it("never treats a stuck-stage-out predecessor as ready even when the input file it feeds is mandatory", async ()=>{
        await toggleInputFileMandatory(projectRootDir, next.ID, 0, true);
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP._isReady(updatedNext)).to.be.false;
      });

      it("still blocks downstream while the predecessor's stage-out is actively being retried", async ()=>{
        const updatedPrevious = await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        DP.runningTasks = [{ ID: previous.ID, state: "stage-out" }];
        expect(DP._isStuckStageOut(updatedPrevious)).to.be.false;
        expect(await DP._isReady(updatedNext)).to.be.false;
      });

      it("does not block a downstream component that only depends on the stuck predecessor via control-flow ordering (previous), not via inputFiles", async ()=>{
        const ctrlOnly = await createNewComponent(projectRootDir, projectRootDir, "task", { x: 200, y: 0 });
        await addLink(projectRootDir, previous.ID, ctrlOnly.ID);
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedCtrlOnly = await fs.readJson(path.resolve(projectRootDir, ctrlOnly.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP._isReady(updatedCtrlOnly)).to.be.true;
      });
    });

    describe("_findStuckPredecessor", ()=>{
      it("returns the inputFile source component when it is stuck at stage-out", async ()=>{
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        const stuck = await DP._findStuckPredecessor(updatedNext);
        expect(stuck).to.not.be.null;
        expect(stuck.ID).to.equal(previous.ID);
      });

      it("returns null when the inputFile source finished normally", async ()=>{
        await updateComponentProperty(projectRootDir, previous.ID, "state", "finished");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        expect(await DP._findStuckPredecessor(updatedNext)).to.be.null;
      });

      it("returns null when the stuck predecessor's stage-out is actively being retried", async ()=>{
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        DP.runningTasks = [{ ID: previous.ID, state: "stage-out" }];
        expect(await DP._findStuckPredecessor(updatedNext)).to.be.null;
      });
    });

    describe("_dispatch permanently-blocked conclusion", ()=>{
      it("concludes the project run as failed, without ever touching the blocked downstream component's own state, once nothing is running and everything pending is unreachable due to a stuck stage-out predecessor", async ()=>{
        await updateComponentProperty(projectRootDir, previous.ID, "state", "stage-out");
        const updatedNext = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        const nextStateBefore = updatedNext.state;
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        DP.firstCall = false;
        DP.currentSearchList = [updatedNext];
        DP.runningTasks = [];
        DP.hasFailedComponent = true; //already set by previous's own "taskCompleted" event in real usage
        const donePromise = new Promise((resolve)=>{
          DP.once("done", resolve);
        });
        await DP._dispatch();
        const state = await donePromise;
        expect(state).to.equal("failed");
        const nextOnDisk = await fs.readJson(path.resolve(projectRootDir, next.name, componentJsonFilename));
        expect(nextOnDisk.state).to.equal(nextStateBefore);
      });
    });

    describe("\"taskCompleted\" event handling", ()=>{
      it("removes the task from runningTasks by reference and flags hasFailedComponent when it ends still at stage-out", ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        const task = { ID: previous.ID, state: "stage-out" };
        DP.runningTasks = [task];
        DP.emit("taskCompleted", "stage-out", task);
        expect(DP.runningTasks).to.not.include(task);
        expect(DP.hasFailedComponent).to.be.true;
      });

      it("removes the task from runningTasks without flagging failure when it finishes successfully", ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        const task = { ID: previous.ID, state: "finished" };
        DP.runningTasks = [task];
        DP.emit("taskCompleted", "finished", task);
        expect(DP.runningTasks).to.not.include(task);
        expect(DP.hasFailedComponent).to.be.false;
      });

      it("leaves other running tasks untouched when a different task completes", ()=>{
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        const stuckTask = { ID: previous.ID, state: "stage-out" };
        const otherTask = { ID: next.ID, state: "running" };
        DP.runningTasks = [stuckTask, otherTask];
        DP.emit("taskCompleted", "stage-out", stuckTask);
        expect(DP.runningTasks).to.deep.equal([otherTask]);
      });
    });

    describe("_dispatchOneComponent finished-skip propagation", ()=>{
      it("still queues successors via _addNextComponent when skipping an already-finished component", async ()=>{
        const updatedPrevious = await updateComponentProperty(projectRootDir, previous.ID, "state", "finished");
        const DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
        await DP._dispatchOneComponent(updatedPrevious);
        expect(DP.pendingComponents.map((c)=>{
          return c.ID;
        })).to.include(next.ID);
      });
    });
  });
  describe("#_isDecidedNotToRun", ()=>{
    //components in a workflow which has run an if: if0 went to the then side (a), not to the
    //else side (b)
    const components = {
      if0: { ID: "if0", type: "if", state: "finished", conditionResult: true, next: ["a"], else: ["b"] },
      a: { ID: "a", type: "task", state: "not-started", previous: ["if0"] },
      b: { ID: "b", type: "task", state: "not-started", previous: ["if0"] },
      off: { ID: "off", type: "task", state: "not-started", disable: true },
      running: { ID: "running", type: "task", state: "running" },
      waiting: { ID: "waiting", type: "task", state: "not-started", previous: ["running"] }
    };
    let DP;
    beforeEach(()=>{
      projectJson = { componentPath: {} };
      DP = new Dispatcher(projectRootDir, rootWF.ID, projectRootDir, "dummy start time", projectJson.componentPath, {}, "");
      sinon.stub(DP, "_getComponent").callsFake(async (ID)=>{
        return components[ID];
      });
    });
    afterEach(()=>{
      sinon.restore();
    });
    it("should be true for a component on the side which was not chosen", async ()=>{
      expect(await DP._isDecidedNotToRun(components.b)).to.be.true;
    });
    it("should be false for a component on the chosen side", async ()=>{
      expect(await DP._isDecidedNotToRun(components.a)).to.be.false;
    });
    it("should be false for a component which is not not-started", async ()=>{
      expect(await DP._isDecidedNotToRun({ ...components.b, state: "finished" })).to.be.false;
    });
    it("should ignore a disabled previous component", async ()=>{
      expect(await DP._isDecidedNotToRun({ ID: "c", type: "task", state: "not-started", previous: ["off", "b"] })).to.be.true;
    });
    it("should be true for a component which gets a file only from the side which was not chosen", async ()=>{
      const c = {
        ID: "c",
        type: "task",
        state: "not-started",
        parent: rootWF.ID,
        inputFiles: [{ name: "x", src: [{ srcNode: "b", srcName: "x" }, { srcNode: rootWF.ID, srcName: "y" }] }]
      };
      expect(await DP._isDecidedNotToRun(c)).to.be.true;
    });
    it("should be false for a component behind a component which may still run", async ()=>{
      expect(await DP._isDecidedNotToRun({ ID: "c", type: "task", state: "not-started", previous: ["b", "waiting"] })).to.be.false;
    });
    it("should be false for a component which depends on nothing", async ()=>{
      expect(await DP._isDecidedNotToRun({ ID: "c", type: "task", state: "not-started" })).to.be.false;
    });
  });
});
