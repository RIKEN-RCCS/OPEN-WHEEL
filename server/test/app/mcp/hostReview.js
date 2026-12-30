/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { strict as assert } from "assert";
import http from "http";
import express from "express";
import { mountReview } from "../../../app/mcp/hostReview.js";

describe("the page where a person allows a remote host", ()=>{
  let server;
  //fetch does not let a test choose the Host header
  const open = (host, { method = "GET", origin, port = server.address().port } = {})=>{
    return new Promise((resolve, reject)=>{
      const headers = { host: port ? `${host}:${port}` : host, ...(origin && { origin }) };
      const request = http.request({ host: "127.0.0.1", port: server.address().port, path: "/host-review", method, headers }, (response)=>{
        response.resume();
        resolve([response.statusCode, response.headers.location]);
      });
      request.on("error", reject);
      request.end();
    });
  };

  const origins = process.env.WHEEL_AGENT_RELAY_ORIGINS;
  before(async ()=>{
    process.env.WHEEL_AGENT_RELAY_ORIGINS = "https://wheel.lab.example, http://Myserver:9000/";
    const app = express();
    mountReview(app, "/host-review", "token of the agents", true);
    await new Promise((resolve)=>{
      server = app.listen(0, "127.0.0.1", resolve);
    });
  });
  after(async ()=>{
    if (origins === undefined)
      delete process.env.WHEEL_AGENT_RELAY_ORIGINS;
    else
      process.env.WHEEL_AGENT_RELAY_ORIGINS = origins;
    server.closeAllConnections();
    await new Promise((resolve)=>{
      server.close(resolve);
    });
  });

  for (const host of ["localhost", "127.0.0.1"]) {
    it(`sends a person who opens it as ${host} to the login`, async ()=>{
      assert.deepEqual(await open(host), [302, "/login"]);
    });
    it(`asks for the login when its own page at ${host} sends an answer`, async ()=>{
      const [status] = await open(host, { method: "POST", origin: `http://${host}:${server.address().port}` });
      assert.equal(status, 401);
    });
  }
  for (const host of ["wheel.example.com", "localhost.example.com", "notlocalhost", "127.0.0.1.example.com"]) {
    it(`refuses the name ${host}`, async ()=>{
      const [status] = await open(host);
      assert.equal(status, 403);
    });
  }
  it("opens under the names set for WHEEL, also behind a proxy that ends https", async ()=>{
    assert.deepEqual(await open("wheel.lab.example", { port: null }), [302, "/login"]);
    assert.deepEqual(await open("myserver", { port: 9000 }), [302, "/login"]);
    assert.deepEqual(await open("wheel.lab.example", { port: null, method: "POST", origin: "https://wheel.lab.example" }), [401, undefined]);
    assert.equal((await open("myserver", { port: 9001 }))[0], 403);
    assert.equal((await open("wheel.lab.example", { port: null, method: "POST", origin: "http://myserver:9000" }))[0], 403);
  });
  it("refuses an answer sent from another page", async ()=>{
    const [status] = await open("localhost", { method: "POST", origin: "http://wheel.example.com" });
    assert.equal(status, 403);
  });
});
