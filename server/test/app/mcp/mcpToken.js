/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { strict as assert } from "assert";
import { mountMcp } from "../../../app/mcp/index.js";

describe("the token of the MCP endpoint", ()=>{
  const names = ["WHEEL_MCP_TOKEN", "WHEEL_MCP_TOKEN_FILE"];
  const before = names.map((name)=>{
    return process.env[name];
  });
  afterEach(()=>{
    names.forEach((name, i)=>{
      if (before[i] === undefined)
        delete process.env[name];
      else
        process.env[name] = before[i];
    });
  });
  it("is refused when it is shorter than 32 characters", ()=>{
    delete process.env.WHEEL_MCP_TOKEN_FILE;
    process.env.WHEEL_MCP_TOKEN = "x".repeat(31);
    assert.throws(()=>{
      mountMcp({});
    }, /32 characters or more/);
  });
});
