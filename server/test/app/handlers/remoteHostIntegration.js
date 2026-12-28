/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

//T1 replacement of the server part of test/cypress/e2e/remoteHost.cy.js (save, read back, edit and
//remove; the Cypress test was removed). The handlers are called with
//the real remote host list (no stubs).
import { remoteHost } from "../../../app/db/db.js";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";

//testee
import { onAddHost, onGetHostList, onUpdateHost, onRemoveHost } from "../../../app/handlers/remoteHost.js";

//all the fields which can be entered in the remote host setting dialog
const allFields = {
  name: "testRemotehost",
  host: "localhost",
  port: 8000,
  user: "testuser",
  path: "/home/testuser",
  keyFile: "/home/testuser/.ssh/id_rsa",
  jobScheduler: "PBSPro",
  numJob: 3,
  queue: ["queue1", "queue2"],
  useBulkjob: true,
  useStepjob: true,
  sharedHost: "sharedRemotehost",
  sharedPath: "/shared/path",
  renewInterval: 5,
  statusCheckInterval: 30,
  maxStatusCheckError: 3,
  execInterval: 2,
  readyTimeout: 2000
};

/**
 * call a remote host handler and wait for its callback
 * @param {(socket: object, ...args: Array<unknown>)=>Promise<void>} handler - handler in remoteHost.js
 * @param {...unknown} args - arguments except socket and callback
 * @returns {Promise<Array<unknown>>} - arguments passed to the callback
 */
async function call(handler, ...args) {
  const socket = { emit: sinon.stub() };
  return new Promise((resolve)=>{
    handler(socket, ...args, (...cbArgs)=>{
      resolve(cbArgs);
    });
  });
}

/**
 * get host list as the home screen does
 * @returns {Promise<Array<object>>} - host list
 */
async function getHostList() {
  return new Promise((resolve)=>{
    onGetHostList(resolve);
  });
}

describe("remote host handlers with the real host list", ()=>{
  const added = [];
  afterEach(async ()=>{
    for (const id of added.splice(0)) {
      if (remoteHost.get(id)) {
        await remoteHost.remove(id);
      }
    }
  });

  it("should save all fields and return them in the host list", async ()=>{
    const [id] = await call(onAddHost, structuredClone(allFields));
    added.push(id);
    expect(id).to.be.a("string");
    const entry = (await getHostList()).find((e)=>{
      return e.id === id;
    });
    expect(entry).to.deep.include(allFields);
  });
  it("should save the edited fields and keep the others", async ()=>{
    const [id] = await call(onAddHost, structuredClone(allFields));
    added.push(id);
    const edited = { ...structuredClone(remoteHost.get(id)), host: "edited.example.com", port: 2222, queue: ["queue3"], useBulkjob: false, readyTimeout: 5000 };
    const [updatedID, stored] = await call(onUpdateHost, edited);
    expect(updatedID).to.equal(id);
    expect(stored).to.include({ host: "edited.example.com", port: 2222, useBulkjob: false, readyTimeout: 5000 });
    const entry = (await getHostList()).find((e)=>{
      return e.id === id;
    });
    expect(entry).to.deep.include({ ...allFields, host: "edited.example.com", port: 2222, queue: ["queue3"], useBulkjob: false, readyTimeout: 5000 });
  });
  it("should not save the host without required fields", async ()=>{
    const before = remoteHost.getAll().length;
    const [result] = await call(onAddHost, { ...structuredClone(allFields), host: "" });
    expect(result).to.be.false;
    expect(remoteHost.getAll()).to.have.lengthOf(before);
  });
  it("should remove only the specified host", async ()=>{
    const [id1] = await call(onAddHost, { ...structuredClone(allFields), name: "host1" });
    const [id2] = await call(onAddHost, { ...structuredClone(allFields), name: "host2" });
    added.push(id1, id2);
    const [result] = await call(onRemoveHost, id1);
    expect(result).to.be.true;
    const ids = (await getHostList()).map((e)=>{
      return e.id;
    });
    expect(ids).not.to.include(id1);
    expect(ids).to.include(id2);
  });
});
