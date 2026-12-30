/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import express from "express";
import { addPageScript, sendPage } from "../../../app/mcp/pageScripts.js";

const BUILT = "<!DOCTYPE html>\n<html>\n  <body>\n    <div id=\"app\"></div>\n  </body>\n</html>\n";

describe("scripts added to the pages of WHEEL", ()=>{
  let dir, server, origin, otherMachine;
  const get = async (page)=>{
    const reply = await fetch(`${origin}/${page}`);

    return { status: reply.status, type: reply.headers.get("content-type"), text: await reply.text() };
  };
  before(async ()=>{
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wheel-pages-"));

    for (const page of ["first", "second"]) {
      fs.writeFileSync(path.join(dir, `${page}.html`), BUILT);
    }
    const app = express();
    app.get("/:page", (req, res)=>{
      sendPage(otherMachine ? { socket: { remoteAddress: "192.0.2.1" } } : req, res, req.params.page, dir);
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve)=>{
      server.once("listening", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  beforeEach(()=>{
    otherMachine = false;
  });
  after(async ()=>{
    await new Promise((resolve)=>{
      server.close(resolve);
      server.closeAllConnections();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("should send the built page unchanged when nothing was added", async ()=>{
    expect((await get("first")).text).to.equal(BUILT);
  });
  it("should add each script once and only to the named page", async ()=>{
    addPageScript("./a/one.js", ["first"]);
    addPageScript("./a/one.js", ["first"]);
    addPageScript("./b/two.js", ["first"]);
    const { status, type, text } = await get("first");
    expect(status).to.equal(200);
    expect(type).to.match(/^text\/html/);
    expect(text.match(/<script type="module" src="[^"]+"><\/script>/g)).to.deep.equal([
      "<script type=\"module\" src=\"./a/one.js\"></script>",
      "<script type=\"module\" src=\"./b/two.js\"></script>"
    ]);
    expect(text.indexOf("two.js")).to.be.below(text.indexOf("</body>"));
    expect((await get("second")).text).to.equal(BUILT);
  });
  it("should send the built page unchanged to another machine", async ()=>{
    otherMachine = true;
    expect((await get("first")).text).to.equal(BUILT);
  });
});
