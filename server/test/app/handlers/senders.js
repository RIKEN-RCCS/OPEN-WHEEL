/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import path from "path";
import fs from "fs-extra";

//testee
import { sendTaskStateList } from "../../../app/handlers/senders.js";

//helper functions
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { getSio, setSio } from "../../../app/core/global.js";
import { sleep } from "../../testUtil.js";

describe("senders UT", ()=>{
  const testDirRoot = "WHEEL_TEST_TMP_SENDERS";
  const projectRootDir = path.resolve(testDirRoot, "testProject.wheel");
  let emitted;
  let savedSio;

  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "test project", null, "test", "test@example.com");
    await createNewComponent(projectRootDir, projectRootDir, "task", { x: 0, y: 0 });
    //one client in the room of the project
    emitted = [];
    savedSio = getSio();
    setSio({
      in: ()=>{
        return {
          fetchSockets: async ()=>{
            return [{ emit: (eventName, ...args)=>{
              emitted.push({ eventName, args });
            } }];
          }
        };
      }
    });
  });
  afterEach(async ()=>{
    setSio(savedSio);
    await sleep(100);
  });
  after(async ()=>{
    await fs.remove(testDirRoot);
  });

  //aicshud/WHEEL#1056: sendTaskStateList did not wait for the directory walk (klaw) and did not
  //handle its errors
  describe("#sendTaskStateList", ()=>{
    it("should send taskStateList before the returned promise is resolved", async ()=>{
      await sendTaskStateList(projectRootDir);
      const events = emitted.map((e)=>{
        return e.eventName;
      });
      expect(events).to.include("taskStateList");
    });
    it("should not throw an uncaught exception when the directory does not exist (removed during the walk)", async ()=>{
      const missingDir = path.resolve(testDirRoot, "removed.wheel");
      const uncaught = [];
      const savedListeners = process.listeners("uncaughtException");
      process.removeAllListeners("uncaughtException");
      process.on("uncaughtException", (e)=>{
        uncaught.push(e);
      });

      try {
        //resolves without sending anything (a rejection would be unhandled in the event listeners)
        await sendTaskStateList(missingDir);
        await sleep(500);
      } finally {
        process.removeAllListeners("uncaughtException");

        for (const listener of savedListeners) {
          process.on("uncaughtException", listener);
        }
      }
      expect(uncaught.map((e)=>{
        return e.message;
      })).to.be.empty;
    });
  });
});
