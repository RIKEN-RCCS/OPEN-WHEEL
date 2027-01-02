/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { expect } from "chai";
import { clearComponentLogs, componentLog, observeRemote } from "../../../app/mcp/collab_core/componentLog.js";

describe("log of a task that ran on another computer", ()=>{
  const root = "/projects/remote-log.wheel";
  const task = { projectRootDir: root, ID: "one", jobID: "4711" };
  const entry = ()=>{
    const entries = componentLog(root, "one");
    expect(entries).to.have.lengthOf(1);
    return entries[0];
  };
  afterEach(()=>{
    clearComponentLogs(root);
  });

  it("shows a task while it runs, then its exit status and the amount of output, never the output", async ()=>{
    let end;
    const running = observeRemote(task, "task", (count)=>{
      count("secret result\n");
      count(Buffer.from("あ"));
      return new Promise((resolve)=>{
        end = resolve;
      });
    });
    expect(entry()).to.include({ role: "task", remote: true, state: "running", output_bytes: 17 });
    end(3);
    expect(await running).to.equal(3);
    expect(entry()).to.include({ state: "failed", exit_code: 3 });
    expect(entry().ended).to.be.a("string");
    expect(JSON.stringify(entry())).to.not.include("secret");
  });

  it("shows a job with its number", async ()=>{
    await observeRemote(task, "job", async ()=>{
      return 0;
    });
    expect(entry()).to.include({ role: "job", remote: true, job_number: "4711", state: "finished", exit_code: 0 });
  });

  it("shows the exit status of a job that failed", async ()=>{
    //the job manager rejects with the status of the scheduler and leaves the exit status in the task
    const failed = { ...task };
    await observeRemote(failed, "job", async ()=>{
      failed.rt = 5;
      throw "FAILED"; //eslint-disable-line no-throw-literal
    }).catch(()=>{});
    expect(entry()).to.include({ state: "failed", job_number: "4711", exit_code: 5 });
  });

  it("does not call a job failed when WHEEL was told to stop, or lost the connection", async ()=>{
    await observeRemote(task, "job", async ()=>{
      return null;
    });
    expect(entry()).to.include({ state: "interrupted" }).and.to.not.have.property("exit_code");
    clearComponentLogs(root);

    const lost = new Error("secret host name");
    let passedOn;
    await observeRemote(task, "job", async ()=>{
      throw lost;
    }).catch((err)=>{
      passedOn = err;
    });
    expect(passedOn).to.equal(lost);
    expect(entry()).to.include({ state: "unknown" });
    expect(JSON.stringify(entry())).to.not.include("secret");
  });
});
