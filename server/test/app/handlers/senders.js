/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//setup test framework
import * as chai from "chai";
import sinon from "sinon";
import path from "path";
import fs from "fs-extra";
const expect = chai.expect;

//testee
import { sendWorkflow, sendTaskStateList, _internal } from "../../../app/handlers/senders.js";

//helper functions
import { getParentDirs, removeParentDirsOfClient, getSio, setSio } from "../../../app/core/global.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { sleep } from "../../testUtil.js";

describe("senders UT", ()=>{
  describe("sendWorkflow", ()=>{
    const projectRootDir = path.resolve("/tmp/senders-ut-project");
    const subDir = path.resolve(projectRootDir, "sub");
    const otherDir = path.resolve(projectRootDir, "other");
    let emitted;
    beforeEach(()=>{
      emitted = [];
      sinon.stub(_internal, "getThreeGenerationFamily").callsFake(async (root, dir)=>{
        return { ID: dir };
      });
      sinon.stub(_internal, "emitAll").callsFake(async (room, eventName, wf)=>{
        emitted.push({ room, eventName, ID: wf.ID });
      });
    });
    afterEach(()=>{
      sinon.restore();
      removeParentDirsOfClient("clientA");
      removeParentDirsOfClient("clientB");
    });
    it("should send requested dir only to the requester and record it", async ()=>{
      const cb = sinon.stub();
      await sendWorkflow(cb, projectRootDir, subDir, "clientA");
      expect(emitted).to.deep.equal([{ room: "clientA", eventName: "workflow", ID: subDir }]);
      expect(getParentDirs(projectRootDir)).to.deep.equal([subDir]);
      expect(cb.calledOnceWith(true)).to.be.true;
    });
    it("should keep displayed dirs of every client", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir, "clientB");
      expect(getParentDirs(projectRootDir)).to.have.members([subDir, otherDir]);
    });
    it("should send every displayed dir to the project room if dir is not specified", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir, "clientB");
      emitted = [];
      await sendWorkflow(null, projectRootDir);
      expect(emitted).to.have.deep.members([
        { room: projectRootDir, eventName: "workflow", ID: subDir },
        { room: projectRootDir, eventName: "workflow", ID: otherDir }
      ]);
    });
    it("should send the same dir only once even if displayed by several clients", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, subDir, "clientB");
      emitted = [];
      await sendWorkflow(null, projectRootDir);
      expect(emitted).to.deep.equal([{ room: projectRootDir, eventName: "workflow", ID: subDir }]);
    });
    it("should send specified dir and every displayed dir without duplication", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir, "clientB");
      emitted = [];
      await sendWorkflow(null, projectRootDir, subDir);
      expect(emitted).to.have.deep.members([
        { room: projectRootDir, eventName: "workflow", ID: subDir },
        { room: projectRootDir, eventName: "workflow", ID: otherDir }
      ]);
      expect(emitted).to.have.lengthOf(2);
    });
    it("should send root dir if no client displays the project", async ()=>{
      await sendWorkflow(null, projectRootDir);
      expect(emitted).to.deep.equal([{ room: projectRootDir, eventName: "workflow", ID: projectRootDir }]);
    });
    it("should not change displayed dirs on broadcast", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir);
      expect(getParentDirs(projectRootDir)).to.deep.equal([subDir]);
    });
    it("should forget displayed dir of disconnected client", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir, "clientB");
      removeParentDirsOfClient("clientA");
      expect(getParentDirs(projectRootDir)).to.deep.equal([otherDir]);
      removeParentDirsOfClient("clientB");
      expect(getParentDirs(projectRootDir)).to.deep.equal([]);
    });
    it("should skip displayed dir which can not be read and continue", async ()=>{
      await sendWorkflow(null, projectRootDir, subDir, "clientA");
      await sendWorkflow(null, projectRootDir, otherDir, "clientB");
      _internal.getThreeGenerationFamily.callsFake(async (root, dir)=>{
        if (dir === subDir) {
          throw new Error("removed");
        }
        return { ID: dir };
      });
      emitted = [];
      const cb = sinon.stub();
      await sendWorkflow(cb, projectRootDir);
      expect(emitted).to.deep.equal([{ room: projectRootDir, eventName: "workflow", ID: otherDir }]);
      expect(cb.calledOnceWith(true)).to.be.true;
    });
    it("should pass error to cb if specified dir can not be read", async ()=>{
      const err = new Error("not found");
      _internal.getThreeGenerationFamily.rejects(err);
      const cb = sinon.stub();
      await sendWorkflow(cb, projectRootDir, subDir);
      expect(cb.calledOnceWith(err)).to.be.true;
    });
  });
  describe("sendTaskStateList", ()=>{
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

    //an exception was not handled when a directory disappeared during the walk: sendTaskStateList did not wait for the directory walk (klaw) and did not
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
});
