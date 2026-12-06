/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
"use strict";

const { expect } = require("chai");
const { describe, it } = require("mocha");
const sinon = require("sinon");
const rewire = require("rewire");

describe("tryToConnect UT", ()=>{
  let onTryToConnect;
  let canConnect;
  let disconnect;
  beforeEach(()=>{
    const rewireTryToConnect = rewire("../../../app/handlers/tryToConnect.js");
    onTryToConnect = rewireTryToConnect.__get__("onTryToConnect");
    canConnect = sinon.stub().resolves(true);
    disconnect = sinon.stub().resolves();
    rewireTryToConnect.__set__("SshClientWrapper", sinon.stub().callsFake(function () {
      return { canConnect, disconnect };
    }));
  });
  afterEach(()=>{
    sinon.restore();
  });
  const hostInfo = ()=>{
    return { name: "testHost", host: "remote.example", user: "testuser", port: 22 };
  };

  it("should call back with \"success\" after the connection is closed", async ()=>{
    const cb = sinon.stub();
    await onTryToConnect("clientID", hostInfo(), cb);
    expect(disconnect.calledOnce).to.be.true;
    expect(cb.calledOnceWith("success")).to.be.true;
  });
  it("should call back with the error of canConnect", async ()=>{
    const err = new Error("ssh: connect to host remote.example port 22: Connection refused");
    err.code = "CONNECTION_REFUSED";
    canConnect.rejects(err);
    const cb = sinon.stub();
    await onTryToConnect("clientID", hostInfo(), cb);
    expect(cb.calledOnce).to.be.true;
    //the argument is sent to the browser through Socket.IO (JSON); the message of an Error is lost there
    const sent = JSON.parse(JSON.stringify(cb.firstCall.args[0]));
    expect(sent.message).to.equal("ssh: connect to host remote.example port 22: Connection refused");
    expect(sent.code).to.equal("CONNECTION_REFUSED");
  });
  it("should keep the properties of HostKeyError which the browser uses", async ()=>{
    const err = new Error("host key verification failed");
    err.code = "HostKeyError";
    err.host = "remote.example";
    err.lineNumber = "3";
    canConnect.rejects(err);
    const cb = sinon.stub();
    await onTryToConnect("clientID", hostInfo(), cb);
    const sent = JSON.parse(JSON.stringify(cb.firstCall.args[0]));
    expect(sent).to.include({ code: "HostKeyError", host: "remote.example", lineNumber: "3" });
  });
  //ssh-client-wrapper >= 3.4.6 returns a Promise from disconnect() which is rejected if the
  //master connection can not be closed; the connection check itself has succeeded
  it("should not leave an unhandled rejection when disconnect fails", async ()=>{
    disconnect.rejects(new Error("disconnect failed"));
    const uncaught = [];
    const savedListeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", (e)=>{
      uncaught.push(e);
    });
    const cb = sinon.stub();
    try {
      await onTryToConnect("clientID", hostInfo(), cb);
      await new Promise((resolve)=>{
        setTimeout(resolve, 100);
      });
    } finally {
      process.removeAllListeners("uncaughtException");

      for (const listener of savedListeners) {
        process.on("uncaughtException", listener);
      }
    }
    expect(uncaught.map((e)=>{
      return e.message;
    })).to.be.empty;
    expect(cb.calledOnceWith("success")).to.be.true;
  });
});
