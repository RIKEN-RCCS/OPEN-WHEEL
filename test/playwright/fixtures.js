/*global document, window*/
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { test as base, expect } from "@playwright/test";
import { io } from "socket.io-client";

//All connections from tests to the WHEEL server (Socket.IO and HTTP) are made here, so that adding
//authentication later only changes this file.

/**
 * connect to the WHEEL server with socket.io-client
 * @param {string} baseURL - URL of the WHEEL server
 * @param {object} [auth] - handshake auth (e.g. { projectRootDir } to receive project events)
 * @returns {Promise<object>} connected socket
 */
async function connect(baseURL, auth) {
  const socket = io(baseURL, { path: "/socket.io/", transports: ["websocket"], auth, reconnection: false });
  await new Promise((resolve, reject)=>{
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

/**
 * emit an event and wait for its acknowledgement; reject when the server returns an Error-like value
 * @param {object} socket - socket.io-client socket
 * @param {string} event - event name
 * @param {...unknown} args - arguments
 * @returns {Promise<unknown>} acknowledgement value
 */
async function call(socket, event, ...args) {
  const rt = await socket.timeout(30000).emitWithAck(event, ...args);
  if (rt instanceof Error || (rt && typeof rt === "object" && typeof rt.message === "string" && typeof rt.stack === "string")) {
    throw new Error(`${event} failed: ${rt.message}`);
  }
  return rt;
}

/**
 * get the ID of the root workflow of a project
 * @param {object} project - project list entry (contains componentPath of prj.wheel.json)
 * @returns {string} component ID
 */
function rootComponentID(project) {
  const entry = Object.entries(project.componentPath).find(([, p])=>{
    return p === "./";
  });
  return entry[0];
}

/**
 * API for preparing test data through the server, not through the screen
 * @param {string} baseURL - URL of the WHEEL server
 * @returns {Promise<object>} api object and its cleanup function
 */
async function createWheelApi(baseURL) {
  const socket = await connect(baseURL);
  const createdProjects = [];
  const api = {
    socket,
    call: call.bind(null, socket),

    /**
     * create a new project with a unique directory name
     * @param {string} [prefix] - prefix of the project name
     * @param {string} [description] - description
     * @returns {Promise<object>} project list entry ({ id, path, name, ... })
     */
    async createProject(prefix = "pw", description = "created by playwright") {
      const name = `${prefix}_${randomUUID().slice(0, 8)}`;
      const rt = await call(socket, "addProject", `${process.env.WHEEL_PROJECT_DIR || "/root"}/${name}`, description);
      expect(rt).toBe(true);
      const list = await call(socket, "getProjectList");
      const project = list.find((e)=>{
        return e.name === name;
      });
      expect(project, `project ${name} is in the project list`).toBeTruthy();
      createdProjects.push(project.id);
      return project;
    },

    /**
     * open a socket that receives the events of a project (workflow, componentTree, ...)
     * @param {string} projectRootDir - project root directory
     * @returns {Promise<object>} socket
     */
    async projectSocket(projectRootDir) {
      return connect(baseURL, { projectRootDir });
    },

    /**
     * read a workflow (the component and its children and grandchildren) through the server.
     * The server answers getWorkflow with true and sends the data as a "workflow" event to the requester.
     * @param {object} project - project list entry returned by createProject
     * @param {string} [componentID] - component ID (default: the root workflow)
     * @returns {Promise<object>} workflow ({ ..., descendants: [...] })
     */
    async getWorkflow(project, componentID) {
      const ID = componentID || rootComponentID(project);
      const received = new Promise((resolve)=>{
        socket.once("workflow", resolve);
      });
      await call(socket, "getWorkflow", project.path, ID);
      return received;
    }
  };
  const cleanup = async ()=>{
    try {
      if (createdProjects.length > 0) {
        await call(socket, "removeProjects", createdProjects);
      }
    } finally {
      socket.disconnect();
    }
  };
  return { api, cleanup };
}

/**
 * save the coverage of the instrumented client (window.__coverage__ as JSON) for coverage-tools/report.js
 * @param {string|undefined} json - coverage data; nothing is saved if it is undefined
 */
async function saveClientCoverage(json) {
  if (typeof json !== "string") {
    return;
  }
  const dir = path.resolve(import.meta.dirname, "../coverage-output/client");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `playwright-${randomUUID()}.json`), json);
}

export const test = base.extend({
  //with WHEEL_COVERAGE=1 (coverage-tools/README.md), collect the coverage of the instrumented client
  //when a page is left and at the end of the test. Pages of other contexts (browser.newContext) are not
  //collected.
  context: async ({ context }, use)=>{
    if (!process.env.WHEEL_COVERAGE) {
      await use(context);
      return;
    }
    await context.exposeFunction("__wheelSaveCoverage", saveClientCoverage);
    await context.addInitScript(()=>{
      window.addEventListener("beforeunload", ()=>{
        window.__wheelSaveCoverage(JSON.stringify(window.__coverage__));
      });
    });
    await use(context);

    for (const page of context.pages()) {
      try {
        await saveClientCoverage(await page.evaluate(()=>{
          return JSON.stringify(window.__coverage__);
        }));
      } catch {
        //the page is already closed
      }
    }
  },

  wheel: async ({ baseURL }, use)=>{
    const { api, cleanup } = await createWheelApi(baseURL);
    await use(api);
    await cleanup();
  },

  //record a renderer crash separately from ordinary failures: the test still fails,
  //and the annotation tells the report that the cause was a crash
  page: async ({ page }, use, testInfo)=>{
    page.on("crash", ()=>{
      testInfo.annotations.push({ type: "renderer-crash", description: page.url() });
    });
    await use(page);
  }
});

/**
 * open the workflow screen of a project, as the home screen does (POST /workflow)
 * @param {object} page - Playwright page
 * @param {string} projectRootDir - project root directory
 */
export async function openProject(page, projectRootDir) {
  await page.goto("./home");
  await page.evaluate((dir)=>{
    sessionStorage.setItem("projectRootDir", "not-set");
    const form = document.createElement("form");
    form.setAttribute("action", "./workflow");
    form.setAttribute("method", "post");
    form.style.display = "none";
    const input = document.createElement("input");
    input.setAttribute("type", "hidden");
    input.setAttribute("name", "project");
    input.setAttribute("value", dir);
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
  }, projectRootDir);
  await page.waitForURL(/\/workflow/);
  await expect(page.locator("svg#component-graph-svg")).toBeVisible();
}

export { expect };
