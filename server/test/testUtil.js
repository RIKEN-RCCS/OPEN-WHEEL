/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import fs from "fs-extra";
import SshClientWrapper from "ssh-client-wrapper";
import { getComponentDir, readComponentJson, writeComponentJson } from "../app/core/componentJsonIO.js";
import { gitInit } from "../app/core/gitOperator2.js";

async function sleep(time) {
  return new Promise((resolve)=>{
    setTimeout(resolve, time);
  });
}

/**
 * Helper function to update a single property WITHOUT validation (for tests that need invalid values)
 * @param {string} projectRootDir - project's root path
 * @param {string} ID - component ID
 * @param {string} prop - property name to update
 * @param {*} value - new value for the property
 * @returns {Promise<object>} - updated component JSON
 */
async function updateComponentProperty(projectRootDir, ID, prop, value) {
  const componentDir = await getComponentDir(projectRootDir, ID, true);
  const currentComponent = await readComponentJson(componentDir);
  currentComponent[prop] = value;
  await writeComponentJson(projectRootDir, componentDir, currentComponent);
  return currentComponent;
}

/**
 * Create a clean test root directory initialised as its own git repository.
 * Call this at the start of each beforeEach that creates files on disk so that
 * WHEEL_TEST_TMP is never a bare (non-git) directory inside the WHEEL source
 * tree (which would show up as untracked in `git status`).
 * @param {string} testDirRoot - path to the test root directory (e.g. "WHEEL_TEST_TMP")
 * @returns {Promise<void>}
 */
async function setupTestDir(testDirRoot) {
  await fs.remove(testDirRoot);
  await fs.ensureDir(testDirRoot);
  await gitInit(testDirRoot, "test", "test@example.com");
}

let testKey;

/**
 * a throwaway key in an ssh-agent of its own, accepted by the test server
 * @param {object} host - settings of the test server
 * @param {string} password - password of the test user, used once to register the key
 * @returns {Promise<object>} - settings to log in with this key
 */
async function registerTestKey(host, password) {
  const dir = fs.mkdtempSync("/tmp/wheel-test-key-"); //short: the path of a socket is limited
  const sock = path.join(dir, "agent");
  const agent = spawn("ssh-agent", ["-D", "-a", sock], { stdio: "ignore" });
  agent.unref();
  process.once("exit", ()=>{
    agent.kill();
    fs.removeSync(dir);
  });

  for (let i = 0; i < 100 && !fs.existsSync(sock); i++) {
    await sleep(50);
  }
  const file = path.join(dir, "key");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "wheel-unit-test", "-f", file]);
  execFileSync("ssh-add", ["-q", file], { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: "ignore" });
  fs.removeSync(file);

  const byPassword = path.join(dir, "p");
  const byKey = path.join(dir, "k");
  fs.mkdirSync(byPassword);
  fs.mkdirSync(byKey);
  //in the image of the test server, ~/.ssh is an empty folder of root
  const ssh = new SshClientWrapper({ ...host, password, noStrictHostKeyChecking: true, ControlPersistDir: byPassword });
  try {
    const publicKey = fs.readFileSync(`${file}.pub`, "utf8").trim();
    const rt = await ssh.exec(`umask 077; [ -w ~/.ssh ] || rmdir ~/.ssh; mkdir -p ~/.ssh && echo '${publicKey}' >> ~/.ssh/authorized_keys`, 60);
    if (rt !== 0) throw new Error(`the test key could not be registered: ${rt}`);
  } finally {
    await ssh.disconnect();
  }
  return { identityAgent: sock, ControlPersistDir: byKey };
}

/**
 * WHEEL logs in with an SSH key only, but the test server knows a password: register a key there once
 * @param {object} hostInfo - settings of the test server; not modified
 * @param {string} [password] - without it the settings are used as they are
 * @returns {Promise<object>} - a copy without password
 */
async function withTestKey(hostInfo, password) {
  const host = { ...hostInfo };
  delete host.password;
  if (!password) return host;
  testKey ??= registerTestKey(host, password);
  return { ...host, ...await testKey };
}

export {
  sleep,
  updateComponentProperty,
  setupTestDir,
  withTestKey
};
