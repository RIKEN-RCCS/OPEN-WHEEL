/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//The MCP server as an AI agent sees it: a real MCP client over HTTP, real project folders and runs of local tasks.
//Every test makes its own project mcp_test_<random> under WHEEL's rootDir. The folders stay there after the test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { projectList, remoteHost } from "../../../app/db/db.js";
import { mountMcp } from "../../../app/mcp/index.js";

const token = randomUUID();
const switches = { WHEEL_MCP_TOKEN: token, WHEEL_MCP_TOKEN_FILE: undefined, WHEEL_MCP_REQUIRE_REVISION: undefined, WHEEL_MCP_USER_TOKENS: undefined };

function setEnvironment(values) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined)
      delete process.env[key];
    else
      process.env[key] = value;
  }
}

describe("MCP server for AI agents", function () {
  this.timeout(60000);
  const environment = Object.fromEntries(Object.keys(switches).map((key)=>{
    return [key, process.env[key]];
  }));
  let http;
  let url;
  let clients;
  let made;

  const connect = async (bearer = token)=>{
    const client = new Client({ name: "test-agent", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${bearer}` } } }));
    clients.push(client);
    return {
      tools: async ()=>{
        return (await client.listTools()).tools;
      },
      call: async (name, args = {})=>{
        const { content } = await client.callTool({ name, arguments: args });
        const text = content.map((part)=>{
          return part.text;
        }).join("\n");
        try {
          return JSON.parse(text);
        } catch {
          return { text };
        }
      }
    };
  };
  const create = async (agent)=>{
    const name = `mcp_test_${randomUUID().slice(0, 8)}`;
    const project = await agent.call("project_create", { name, description: "made by a test" });
    assert.ok(project.id, JSON.stringify(project));
    made.push(project.id);
    return { name, ...project };
  };
  const task = (ref, script)=>{
    return [
      { op: "add_component", type: "task", ref, name: ref, props: { script: "run.sh" } },
      { op: "write_file", id: `$${ref}`, filename: "run.sh", content: `#!/bin/bash\n${script}\n` }
    ];
  };
  const names = async (agent, project)=>{
    const { children } = await agent.call("workflow_get", { project });
    return children.map((c)=>{
      return c.name;
    }).sort();
  };

  before(async ()=>{
    setEnvironment(switches);
    const app = express();
    app.use(express.json());
    mountMcp(app, "/");
    await new Promise((resolve)=>{
      http = app.listen(0, "127.0.0.1", resolve);
    });
    url = new URL(`http://127.0.0.1:${http.address().port}/mcp`);
  });
  beforeEach(()=>{
    clients = [];
    made = [];
  });
  afterEach(async ()=>{
    for (const client of clients)
      await client.close();
    await projectList.removeMany(made.filter((id)=>{
      return projectList.get(id);
    }));
  });
  after(async ()=>{
    http.closeAllConnections();
    await new Promise((resolve)=>{
      http.close(resolve);
    });
    setEnvironment(environment);
  });

  it("lets nobody in without the token", async ()=>{
    await assert.rejects(connect("wrong"), /unauthorized/);
  });

  it("creates, renames, describes and deletes a project", async ()=>{
    const agent = await connect();
    const { id, name, path: first } = await create(agent);
    assert.ok(fs.existsSync(path.join(first, "prj.wheel.json")));

    const { path: second } = await agent.call("project_update", { project: id, new_name: `${name}_2`, description: "changed" });
    const now = await agent.call("project_get", { project: id });
    assert.deepEqual([now.name, now.description, fs.existsSync(first), fs.existsSync(second)], [`${name}_2`, "changed", false, true]);

    await agent.call("project_delete", { project: id, confirm_name: "another name" });
    assert.ok(fs.existsSync(second), "a wrong name deletes nothing");
    await agent.call("project_delete", { project: id, confirm_name: `${name}_2` });
    assert.equal(fs.existsSync(second), false);
    const { projects } = await agent.call("project_list");
    assert.equal(projects.some((p)=>{
      return p.id === id;
    }), false);
  });

  it("builds a workflow in one batch, runs it and reads the result", async ()=>{
    const agent = await connect();
    const { id: project } = await create(agent);
    const { refs } = await agent.call("workflow_apply_batch", { project, operations: [
      ...task("first", "echo 6 > number.txt"),
      { op: "add_output_file", id: "$first", name: "number.txt" },
      ...task("second", "echo $(( $(cat number.txt) * 7 )) > answer.txt"),
      { op: "add_file_link", src: "$first", src_file: "number.txt", dst: "$second", dst_file: "number.txt" }
    ] });
    assert.ok(refs?.second);
    assert.equal((await agent.call("project_run", { project })).accepted, true);
    assert.equal((await agent.call("project_wait", { project, timeout_s: 50 })).state, "finished");
    assert.equal((await agent.call("component_read_file", { project, component_id: refs.second, filename: "answer.txt" })).content, "42\n");
  });

  it("undoes the whole batch when one step fails", async ()=>{
    const agent = await connect();
    const { id: project, path: root } = await create(agent);
    await agent.call("workflow_apply_batch", { project, operations: task("kept", "echo old") });
    const failed = await agent.call("workflow_apply_batch", { project, operations: [
      ...task("new", "echo new"),
      { op: "add_link", src: "$new", dst: "no such component" }
    ] });
    assert.equal(failed.refs, undefined, JSON.stringify(failed));
    assert.deepEqual(await names(agent, project), ["kept"]);
    assert.equal(fs.existsSync(path.join(root, "new")), false);
    assert.equal(fs.readFileSync(path.join(root, "kept", "run.sh"), "utf8"), "#!/bin/bash\necho old\n");
  });

  it("refuses an unknown argument in every tool", async ()=>{
    const agent = await connect();
    const tools = await agent.tools();
    assert.ok(tools.length > 20);

    for (const { name, inputSchema } of tools) {
      assert.equal(inputSchema.additionalProperties, false, name);
      const { text } = await agent.call(name, { not_an_argument: 1 });
      assert.match(text ?? "", /not_an_argument/, name);
    }
  });

  it("keeps the other branch when an if leads to the same component on both", async ()=>{
    const agent = await connect();
    for (const isElse of [true, false]) {
      const { id: project, path: root } = await create(agent);
      const { refs } = await agent.call("workflow_apply_batch", { project, operations: [
        { op: "add_component", type: "if", ref: "check", name: "check", props: { condition: "1 == 1" } },
        ...task("both", "true"),
        { op: "add_link", src: "$check", dst: "$both" },
        { op: "add_link", src: "$check", dst: "$both", is_else: true }
      ] });
      await agent.call("workflow_edit", { project, operation: { op: "remove_link", src: refs.check, dst: refs.both, is_else: isElse } });
      const [check, both] = ["check", "both"].map((name)=>{
        return JSON.parse(fs.readFileSync(path.join(root, name, "cmp.wheel.json"), "utf8"));
      });
      const left = [check.next, check.else, both.previous];
      assert.deepEqual(left, isElse ? [[refs.both], [], [refs.check]] : [[], [refs.both], [refs.check]]);
    }
  });

  it("refuses a property that would not be saved, and names the operation that does it", async ()=>{
    const agent = await connect();
    const { id: project } = await create(agent);
    const { refs } = await agent.call("workflow_apply_batch", { project, operations: [
      { op: "add_component", type: "if", ref: "check", name: "check", props: { condition: "1 == 1" } },
      ...task("yes", "true"),
      ...task("no", "true"),
      { op: "add_link", src: "$check", dst: "$yes" },
      { op: "add_link", src: "$check", dst: "$no", is_else: true }
    ] });
    const read = async ()=>{
      return (await agent.call("workflow_get", { project, component_id: refs.check })).component;
    };
    const set = (props)=>{
      return agent.call("workflow_edit", { project, operation: { op: "update_component", id: refs.check, props } });
    };
    const before = await read();
    assert.deepEqual([before.next, before.else], [[refs.yes], [refs.no]]);

    //as an open model did it: "true" is no property of WHEEL, and links are not changed through props
    for (const [props, operation] of [
      [{ true: [refs.no], else: [refs.yes] }, /add_link/],
      [{ next: [refs.no] }, /add_link/],
      [{ inputFiles: [{ name: "a.txt", src: [] }] }, /add_input_file/],
      [{ pos: { x: 1, y: 2 } }, /move_component/],
      [{ description: "new", colour: "red" }, /'colour'/]
    ]) {
      const answer = await set(props);
      assert.equal(answer.code, "NOT_A_PROPERTY", JSON.stringify(answer));
      assert.match(answer.error, operation);
      assert.deepEqual(await read(), before);
    }

    assert.equal((await set({ next: before.next, else: before.else, description: "same links" })).code, undefined);
    assert.equal((await read()).description, "same links");
  });

  it("never answers success for an edit that is not in the saved project", async ()=>{
    const agent = await connect();
    const wrong = [];
    const has = (list, ...wanted)=>{
      return list.length === wanted.length && wanted.every((id)=>{
        return list.includes(id);
      });
    };
    //[what is asked for, the operation, is it in the saved project?]
    const cases = [
      ["a name with forbidden characters", ({ check })=>{
        return { op: "update_component", id: check, name: "a b*c" };
      }, ({ check })=>{
        return check.name === "a b*c";
      }],
      ["a position given to update_component", ({ check })=>{
        return { op: "update_component", id: check, pos: { x: 7, y: 8 } };
      }, ({ check })=>{
        return check.pos.x === 7;
      }],
      ["a property beside props", ({ yes })=>{
        return { op: "update_component", id: yes, script: "other.sh" };
      }, ({ yes })=>{
        return yes.script === "other.sh";
      }],
      ["a name given to move_component", ({ yes })=>{
        return { op: "move_component", id: yes, pos: { x: 1, y: 1 }, name: "moved" };
      }, ({ yes })=>{
        return yes.name === "moved";
      }],
      ["removing a link that is not there", ({ yes, no })=>{
        return { op: "remove_link", src: yes, dst: no };
      }, ()=>{
        return false;
      }],
      ["removing an else link without is_else", ({ check, no })=>{
        return { op: "remove_link", src: check, dst: no };
      }, ({ check, no })=>{
        return has(check.else) && has(no.previous);
      }],
      ["adding an else link that is there", ({ check, no })=>{
        return { op: "add_link", src: check, dst: no, is_else: true };
      }, ({ check, yes, no })=>{
        return has(check.else, no.ID) && has(check.next, yes.ID);
      }],
      ["adding a file link that is there", ({ yes, no })=>{
        return { op: "add_file_link", src: yes, src_file: "a.txt", dst: no, dst_file: "a.txt" };
      }, ({ yes })=>{
        return yes.outputFiles[0].dst.length === 1;
      }],
      ["removing a file link that is not there", ({ yes, no })=>{
        return { op: "remove_file_link", src: yes, src_file: "b.txt", dst: no, dst_file: "a.txt" };
      }, ()=>{
        return false;
      }],
      ["a file link to a pattern", ({ yes, no })=>{
        return { op: "add_file_link", src: yes, src_file: "b.txt", dst: no, dst_file: "*.txt" };
      }, ({ no }, [{ note }])=>{
        return /saved as '.\/'/.test(note) && no.inputFiles.some((f)=>{
          return f.name === "./";
        });
      }],
      ["write_file without content", ({ yes })=>{
        return { op: "write_file", id: yes, filename: "run.sh" };
      }, ()=>{
        return false;
      }]
    ];
    for (const [what, operation, saved] of cases) {
      const { id: project } = await create(agent);
      const { refs } = await agent.call("workflow_apply_batch", { project, operations: [
        { op: "add_component", type: "if", ref: "check", name: "check", props: { condition: "1 == 1" } },
        ...task("yes", "true"),
        ...task("no", "true"),
        { op: "add_link", src: "$check", dst: "$yes" },
        { op: "add_link", src: "$check", dst: "$no", is_else: true },
        { op: "add_output_file", id: "$yes", name: "a.txt" },
        { op: "add_output_file", id: "$yes", name: "b.txt" },
        { op: "add_file_link", src: "$yes", src_file: "a.txt", dst: "$no", dst_file: "a.txt" }
      ] });
      const read = async ()=>{
        const found = {};
        for (const [ref, id] of Object.entries(refs))
          found[ref] = (await agent.call("workflow_get", { project, component_id: id })).component;
        return found;
      };
      const before = await read();
      const answer = await agent.call("workflow_edit", { project, operation: operation(refs) });
      const after = await read();
      const refused = Boolean(answer.error || answer.text);
      if (refused ? JSON.stringify(after) !== JSON.stringify(before) : !saved(after, answer.results))
        wrong.push(`${what}: ${JSON.stringify(answer.error ?? answer.text ?? answer.results)}`);
    }
    assert.deepEqual(wrong, []);

    const { id: project } = await create(agent);
    for (const args of [{ project, name: "other" }, { project }]) {
      const answer = await agent.call("project_update", args);
      assert.ok(answer.error || answer.text, JSON.stringify(answer));
    }
  });

  it("lets one of two agents win that change the same version", async ()=>{
    const [one, two] = [await connect(), await connect()];
    const { id: project } = await create(one);
    const { revision } = await one.call("workflow_get", { project });
    const add = (agent, name)=>{
      return agent.call("workflow_edit", { project, base_revision: revision, operation: { op: "add_component", type: "task", name } });
    };
    const answers = await Promise.all([add(one, "from_one"), add(two, "from_two")]);
    const refused = answers.filter((a)=>{
      return a.code === "REVISION_CONFLICT";
    });
    assert.equal(refused.length, 1, JSON.stringify(answers));
    assert.equal((await names(one, project)).length, 1);
    const { changes } = await two.call("workflow_changes_since", { project, base_revision: revision });
    assert.equal(changes.length, 1, "the loser can see what the other one did");
  });

  it("changes no remote host before a person has agreed, and takes no password", async ()=>{
    const agent = await connect();
    const hosts = JSON.stringify(remoteHost.getAll());
    const host = { name: "mcp_test_host", host: "cluster.example.com", port: 22, username: "alice" };
    const asked = await agent.call("remotehost_create", { host });
    assert.match(JSON.stringify(asked), /approv|review|pending/i);
    const refused = await agent.call("remotehost_create", { host: { ...host, password: "made-up" } });
    assert.doesNotMatch(JSON.stringify(refused), /made-up/);
    assert.equal(JSON.stringify(remoteHost.getAll()), hosts);
  });
});
