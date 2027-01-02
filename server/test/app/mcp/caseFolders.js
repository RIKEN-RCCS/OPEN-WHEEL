/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import path from "node:path";
import os from "node:os";
import fs from "fs-extra";
import { expect } from "chai";
import { listCases } from "../../../app/mcp/caseFolders.js";

describe("case folders of a parameter study told to an agent", function () {
  let root;
  const study = { ID: "s1", type: "parameterStudy", name: "ps" };
  const put = async (rel, json)=>{
    await fs.outputJson(path.join(root, rel, "cmp.wheel.json"), json);
  };
  beforeEach(async ()=>{
    root = await fs.mkdtemp(path.join(os.tmpdir(), "wheel-cases-"));
    await put(".", { ID: "root", type: "workflow" });
  });
  afterEach(async ()=>{
    await fs.remove(root);
  });

  it("names the folder of each case, which is next to the component and not inside it", async ()=>{
    await put("ps", study);
    await put("ps_n_10", { ...study, subComponent: true, state: "finished", env: { WHEEL_PS_PARAM_n: "10" } });
    const { list } = await listCases(root, { root: "./", s1: "./ps" }, study);
    expect(list).to.deep.equal([{ case: "ps_n_10", folder: "ps_n_10", values: { n: "10" }, state: "finished" }]);
    expect(await fs.pathExists(path.join(root, list[0].folder, "cmp.wheel.json"))).to.equal(true);
  });

  it("gives the folder from the top of the project for a study inside a workflow", async ()=>{
    await put("wf", { ID: "w1", type: "workflow" });
    await put("wf/ps", study);
    await put("wf/ps_n_10", { ...study, subComponent: true, state: "finished", env: {} });
    const { list } = await listCases(root, { root: "./", w1: "./wf", s1: "./wf/ps" }, study);
    expect(list[0].folder).to.equal("wf/ps_n_10");
  });
});
