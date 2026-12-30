/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io } from "socket.io-client";
import { enablePersonMessages, registerPersonMessage } from "../../../app/mcp/personMessage.js";

describe("messages to the AI agent follow the MCP switch", ()=>{
  let http;
  let server;
  let sockets;
  const screen = async ()=>{
    const socket = io(`http://127.0.0.1:${http.address().port}`, { auth: { projectRootDir: "/no/such/project" }, forceNew: true, transports: ["websocket"] });
    sockets.push(socket);
    await new Promise((resolve)=>{
      socket.once("connect", resolve);
    });
    return socket;
  };
  beforeEach(async ()=>{
    sockets = [];
    http = createServer();
    server = new Server(http);
    server.on("connection", registerPersonMessage);
    await new Promise((resolve)=>{
      http.listen(0, "127.0.0.1", resolve);
    });
  });
  afterEach(async ()=>{
    for (const socket of sockets)
      socket.close();
    await server.close();
  });
  it("answers the screen only after MCP has been turned on", async ()=>{
    const before = await screen();
    await assert.rejects(before.timeout(300).emitWithAck("getAgentTalk", {}));
    enablePersonMessages();
    const after = await screen();
    assert.deepEqual(await after.timeout(3000).emitWithAck("getAgentTalk", {}), { ok: false, code: "NOT_FOUND" });
  });
});
