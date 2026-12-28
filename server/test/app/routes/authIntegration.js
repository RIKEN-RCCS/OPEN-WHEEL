/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//T1 replacement of test/cypress/e2e/auth.cy.js (removed).
//A real WHEEL server is started as a child process with authentication enabled and a real user DB,
//and the redirects are checked over HTTP. The screens themselves are checked by the E2E scenario S7.
import path from "path";
import os from "os";
import net from "net";
import { spawn, execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import { createNewProject } from "../../../app/core/projectOperations.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, "../../..");
const user = "anonymous";
const password = "WheelTest123!";

/**
 * get a free TCP port
 * @returns {Promise<number>} - port number
 */
async function getFreePort() {
  return new Promise((resolve, reject)=>{
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", ()=>{
      const { port } = srv.address();
      srv.close(()=>{
        resolve(port);
      });
    });
  });
}

/**
 * wait until the server accepts HTTP requests
 * @param {string} url - url to be checked
 * @param {object} child - server process
 * @param {number} timeout - timeout in msec
 */
async function waitForServer(url, child, timeout) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (child.exitCode !== null) {
      throw new Error(`WHEEL server exited with code ${child.exitCode}`);
    }
    try {
      await fetch(url, { redirect: "manual" });
      return;
    } catch {
      await new Promise((resolve)=>{
        setTimeout(resolve, 200);
      });
    }
  }
  throw new Error("WHEEL server did not start");
}

/**
 * minimal cookie jar for one browser session
 */
class Browser {
  constructor(baseURL) {
    this.baseURL = baseURL;
    this.cookies = new Map();
  }

  async request(urlPath, options = {}) {
    const headers = { ...options.headers };
    if (this.cookies.size > 0) {
      headers.cookie = Array.from(this.cookies.entries()).map(([k, v])=>{
        return `${k}=${v}`;
      })
        .join("; ");
    }
    const res = await fetch(`${this.baseURL}${urlPath}`, { ...options, headers, redirect: "manual" });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const index = pair.indexOf("=");
      this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return res;
  }

  async get(urlPath) {
    return this.request(urlPath);
  }

  async post(urlPath, body) {
    return this.request(urlPath, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString()
    });
  }

  async login(username, pw) {
    return this.post("/login", { username, password: pw });
  }
}

describe("login and redirect with a real WHEEL server (auth)", function () {
  this.timeout(60000);
  let child;
  let workDir;
  let baseURL;
  let log = "";
  before(async ()=>{
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), "wheel-auth-test-"));
    const port = await getFreePort();
    baseURL = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      NODE_ENV: "test",
      HOME: workDir,
      WHEEL_CONFIG_DIR: path.join(workDir, "config"),
      WHEEL_USER_DB_DIR: path.join(workDir, "userdb"),
      WHEEL_SESSION_DB_DIR: path.join(workDir, "sessiondb"),
      WHEEL_TEMPD: path.join(workDir, "tempd"),
      WHEEL_USE_HTTP: "1",
      WHEEL_PORT: String(port),
      WHEEL_ENABLE_AUTH: "YES",
      WHEEL_LOG_LEVEL: "OFF"
    };
    for (const dir of ["config", "userdb", "sessiondb", "tempd"]) {
      await fs.ensureDir(path.join(workDir, dir));
    }
    //the server commits to git when it opens a project, and HOME is this directory
    await fs.outputFile(path.join(workDir, ".gitconfig"), "[user]\n\tname = wheel test\n\temail = wheel-test@example.com\n");
    await promisify(execFile)("node", ["bin/passwordDBTool.js", "-u", user, "-p", password, "-c"], { cwd: serverDir, env });
    child = spawn("node", ["app/index.js"], { cwd: serverDir, env });
    child.stdout.on("data", (d)=>{
      log += d;
    });
    child.stderr.on("data", (d)=>{
      log += d;
    });

    try {
      await waitForServer(`${baseURL}/login`, child, 50000);
    } catch (e) {
      console.log(log);
      throw e;
    }
  });
  after(async ()=>{
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve)=>{
        child.once("exit", resolve);
      });
      child.kill();
      await exited;
    }
    if (workDir) {
      await fs.remove(workDir);
    }
  });

  it("can access to login page (auth test 1)", async ()=>{
    const browser = new Browser(baseURL);
    const res = await browser.get("/");
    expect(res.status).to.equal(302);
    expect(res.headers.get("location")).to.equal("/login");
    const loginPage = await browser.get("/login");
    expect(loginPage.status).to.not.equal(302);
  });
  it("should be redirected to login page after attempting login with illegal user (auth test2)", async ()=>{
    const browser = new Browser(baseURL);
    await browser.get("/");
    const res = await browser.login("hoge", "huga");
    expect(res.status).to.equal(302);
    expect(res.headers.get("location")).to.equal("/login");
    const home = await browser.get("/home");
    expect(home.headers.get("location")).to.equal("/login");
  });
  it("should be redirected to login page after attempting login with illegal password (auth test3)", async ()=>{
    const browser = new Browser(baseURL);
    await browser.get("/");
    const res = await browser.login(user, "huga");
    expect(res.status).to.equal(302);
    expect(res.headers.get("location")).to.equal("/login");
    const home = await browser.get("/home");
    expect(home.headers.get("location")).to.equal("/login");
  });

  //the page which was requested before login, and the page shown after login
  [["/", "/"], ["/login", "/"], ["/home", "/home"]].forEach(([requested, expected], i)=>{
    it(`should be redirected to home page after successful login (auth test${i + 4}, ${requested})`, async ()=>{
      const browser = new Browser(baseURL);
      await browser.get(requested);
      const res = await browser.login(user, password);
      expect(res.status).to.equal(302);
      //baseURL is "", so successReturnToOrRedirect without returnTo sends "" which is the same as "/"
      expect(res.headers.get("location") || "/").to.equal(expected);
      //home route sets "home" cookie before sending the page
      const home = await browser.get("/home");
      expect(home.status).to.not.equal(302);
      expect(browser.cookies.has("home")).to.be.true;
    });
  });

  it("should be redirected to workflow page after successful login (auth test8)", async ()=>{
    const projectRootDir = path.join(workDir, "WHEEL_TEST_PROJECT_FOR_AUTH_E2E.wheel");
    await createNewProject(projectRootDir, "WHEEL_TEST_PROJECT_FOR_AUTH_E2E", null, "test", "test@example.com");

    //not logged in
    const anonymous = new Browser(baseURL);
    const rejected = await anonymous.post("/workflow", { project: projectRootDir });
    expect(rejected.status).to.equal(302);
    expect(rejected.headers.get("location")).to.equal("/login");
    expect(anonymous.cookies.has("rootDir")).to.be.false;

    const browser = new Browser(baseURL);
    await browser.get("/home");
    await browser.login(user, password);
    const res = await browser.post("/workflow", { project: projectRootDir });
    expect(res.status).to.not.equal(302);
    expect(decodeURIComponent(browser.cookies.get("rootDir"))).to.equal(projectRootDir);
  });
});
