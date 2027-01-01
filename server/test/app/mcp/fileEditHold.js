/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//A person types in the text editor while an AI agent works on the same project:
//a real screen connection (socket.io) and a real MCP client, one project folder for each test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import { Server } from "socket.io";
import { io } from "socket.io-client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { projectList } from "../../../app/db/db.js";
import { getSio, setSio } from "../../../app/core/global.js";
import { mountMcp } from "../../../app/mcp/index.js";
import { registerEditHold } from "../../../app/mcp/editHold.js";

describe("a script that a person is editing", function () {
  this.timeout(60000);
  const token = randomUUID();
  const before_ = process.env.WHEEL_MCP_TOKEN;
  let server, sio, sioBefore, port, agent, project, root, ids, screens;

  const call = async (name, args)=>{
    const { content } = await agent.callTool({ name, arguments: args });
    return JSON.parse(content[0].text);
  };
  const screen = async ()=>{
    const socket = io(`http://127.0.0.1:${port}`, { auth: { projectRootDir: root }, forceNew: true });
    screens.push(socket);
    await new Promise((resolve, reject)=>{
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return socket;
  };
  const write = (id, content, more = {})=>{
    return call("workflow_apply_batch", { project: project.id, operations: [{ op: "write_file", id, filename: "run.sh", content }], ...more });
  };
  const script = (name)=>{
    return fs.readFileSync(path.join(root, name, "run.sh"), "utf8");
  };

  before(async ()=>{
    process.env.WHEEL_MCP_TOKEN = token;
    const app = express();
    app.use(express.json());
    mountMcp(app, "/");
    server = http.createServer(app);
    sio = new Server(server);
    sioBefore = getSio();
    setSio(sio);
    sio.on("connection", (socket)=>{
      socket.join(socket.handshake.auth.projectRootDir);
      registerEditHold(socket);
    });
    await new Promise((resolve)=>{
      server.listen(0, "127.0.0.1", resolve);
    });
    port = server.address().port;
  });
  beforeEach(async ()=>{
    screens = [];
    agent = new Client({ name: "test-agent", version: "1" });
    await agent.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    project = await call("project_create", { name: `mcp_test_${randomUUID().slice(0, 8)}`, description: "made by a test" });
    root = projectList.get(project.id).path;
    const made = await call("workflow_apply_batch", { project: project.id, operations: ["a", "b"].flatMap((name)=>{
      return [{ op: "add_component", type: "task", ref: name, name, props: { script: "run.sh" } },
        { op: "write_file", id: `$${name}`, filename: "run.sh", content: "first\n" }];
    }) });
    ids = made.refs;
    assert.ok(ids?.a && ids?.b, JSON.stringify(made));
  });
  afterEach(async ()=>{
    for (const socket of screens)
      socket.disconnect();
    await agent.close();
    await projectList.removeMany([project.id]);
  });
  after(async ()=>{
    setSio(sioBefore);
    await sio.close();
    if (before_ === undefined)
      delete process.env.WHEEL_MCP_TOKEN;
    else
      process.env.WHEEL_MCP_TOKEN = before_;
  });

  it("is not changed by an agent, other components are", async ()=>{
    const person = await screen();
    const reply = await person.emitWithAck("holdFileEdit", path.join(root, "a"));
    assert.equal(reply.held, true, JSON.stringify(reply));

    const refused = await write(ids.a, "agent\n");
    assert.equal(refused.code, "EDIT_IN_PROGRESS", JSON.stringify(refused));
    assert.equal(script("a"), "first\n");

    await write(ids.b, "agent\n");
    assert.equal(script("b"), "agent\n");
  });

  it("is changed by a waiting agent as soon as the person closes the file", async ()=>{
    const person = await screen();
    await person.emitWithAck("holdFileEdit", path.join(root, "a"));
    let done = false;
    const waiting = write(ids.a, "agent\n", { wait_for_person_s: 20 }).then((answer)=>{
      done = true;
      return answer;
    });
    await new Promise((resolve)=>{
      setTimeout(resolve, 1500);
    });
    assert.equal(done, false);
    assert.equal(script("a"), "first\n");

    await person.emitWithAck("releaseFileEdit", path.join(root, "a"));
    await waiting;
    assert.equal(script("a"), "agent\n");
  });

  it("is sent to the open screens when an agent has changed it, not when the change was rolled back", async ()=>{
    const person = await screen();
    const got = [];
    person.on("fileWritten", (file)=>{
      got.push(file);
    });
    const failed = await call("workflow_apply_batch", { project: project.id, operations: [
      { op: "write_file", id: ids.a, filename: "run.sh", content: "wrong\n" },
      { op: "add_link", src: ids.a, dst: "no such component" }
    ] });
    assert.ok(failed.code, JSON.stringify(failed));
    await write(ids.a, "agent\n");
    await person.emitWithAck("getComponentHolds", null); //everything sent before has arrived
    assert.deepEqual(got, [{ dirname: path.join(root, "a"), filename: "run.sh", content: "agent\n" }]);
  });

  it("is free again when the screen is gone", async ()=>{
    const person = await screen();
    await person.emitWithAck("holdFileEdit", path.join(root, "a"));
    person.disconnect();
    await write(ids.a, "agent\n", { wait_for_person_s: 20 });
    assert.equal(script("a"), "agent\n");
  });

  it("does not keep a person out of the settings of its component", async ()=>{
    const person = await screen();
    const other = await screen();
    await person.emitWithAck("holdFileEdit", path.join(root, "a"));

    for (const socket of [other, person]) {
      assert.equal((await socket.emitWithAck("holdComponent", ids.a)).held, true);
      const saved = await socket.emitWithAck("savePersonEdit", { id: ids.a, base: { description: null }, values: { description: null } });
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }
  });
});
