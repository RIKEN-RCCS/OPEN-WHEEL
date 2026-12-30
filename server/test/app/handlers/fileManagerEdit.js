/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { expect } from "chai";
import { onCreateNewDir, onCreateNewFile } from "../../../app/handlers/fileManager.js";
import { fileManagerEdit } from "../../../app/mcp/fileManagerEdit.js";
import { projectJsonFilename } from "../../../app/db/db.js";

describe("file handlers as the browser reaches them", ()=>{
  let dir;
  const call = (event, handler, failure, ...args)=>{
    return new Promise((resolve)=>{
      fileManagerEdit(event, handler, failure)(dir, ...args, resolve);
    });
  };
  beforeEach(async ()=>{
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wheel-file-edit-"));
  });
  afterEach(async ()=>{
    await fs.remove(dir);
  });

  it("creates a directory and a file in a directory which is not a project", async ()=>{
    //the answer of the handlers is null here, because "git add" fails outside a repository; the disk is what counts
    await call("createNewDir", onCreateNewDir, null, path.join(dir, "made"));
    await call("createNewFile", onCreateNewFile, null, path.join(dir, "a.txt"));
    expect((await fs.readdir(dir)).sort()).to.deep.equal(["a.txt", "made"]);
  });

  it("still refuses a project which is not in the project list", async ()=>{
    await fs.writeJson(path.join(dir, projectJsonFilename), { version: 2.1, name: "lost", root: dir, state: "not-started" });
    expect(await call("createNewDir", onCreateNewDir, null, path.join(dir, "made"))).to.equal(null);
    expect(await fs.pathExists(path.join(dir, "made"))).to.equal(false);
  });
});
