/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */

import { expect } from "chai";
import sinon from "sinon";
import net from "node:net";
import {
  hasEntry,
  addSsh,
  getSsh,
  getSshHostinfo,
  removeSsh,
  askPassword,
  createSsh,
  _internal
} from "../../../app/core/sshManager.js";
import * as sshManager from "../../../app/core/sshManager.js";
describe("#hasEntry", ()=>{
  let dbMock;

  beforeEach(()=>{
    dbMock = new Map();
    sinon.stub(_internal, "db").value(dbMock);
  });
  afterEach(()=>{
    sinon.restore();
  });

  it("should return false if the projectRootDir is not in db", ()=>{
    const result = hasEntry("/path/to/projectA", "someID");
    expect(result).to.be.false;
  });

  it("should return false if db has the projectRootDir but does not have the id", ()=>{
    const projectDir = "/path/to/projectB";
    dbMock.set(projectDir, new Map());

    const result = hasEntry(projectDir, "missingID");
    expect(result).to.be.false;
  });

  it("should return true if db has the projectRootDir and the id", ()=>{
    const projectDir = "/path/to/projectC";
    const id = "existingID";

    const subMap = new Map();
    subMap.set(id, { ssh: "dummySshObject" });
    dbMock.set(projectDir, subMap);

    const result = hasEntry(projectDir, id);
    expect(result).to.be.true;
  });
});

describe("#addSsh", ()=>{
  let dbMock;

  beforeEach(()=>{
    dbMock = new Map();
    sinon.stub(_internal, "db").value(dbMock);
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should create a new Map when the projectRootDir does not exist in db", ()=>{
    const projectRootDir = "/dummy/path";
    const hostinfo = { id: "host-123" };
    const ssh = { connect: ()=>{} };
    const isStorage = false;

    addSsh(projectRootDir, hostinfo, ssh, isStorage);

    expect(dbMock.has(projectRootDir)).to.be.true;
    const projectMap = dbMock.get(projectRootDir);
    expect(projectMap.get("host-123")).to.deep.equal({ ssh, hostinfo, isStorage });
  });

  it("should reuse existing Map when the projectRootDir already exists in db", ()=>{
    const projectRootDir = "/exists/path";
    const existingMap = new Map();
    dbMock.set(projectRootDir, existingMap);

    const hostinfo = { id: "host-999" };
    const ssh = { connect: ()=>{} };
    const isStorage = true;

    addSsh(projectRootDir, hostinfo, ssh, isStorage);

    expect(dbMock.get(projectRootDir).get("host-999")).to.deep.equal({ ssh, hostinfo, isStorage });
  });
});

describe("#getSsh", ()=>{
  let hasEntryStub;
  let dbMock;

  beforeEach(()=>{
    hasEntryStub = sinon.stub(_internal, "hasEntry");
    dbMock = new Map();
    sinon.stub(_internal, "db").value(dbMock);
  });
  afterEach(()=>{
    sinon.restore();
  });

  it("should throw an error if ssh instance is not registered for the project", ()=>{
    hasEntryStub.returns(false);
    const projectRootDir = "/mock/project/root";
    const hostID = "someHostID";

    try {
      getSsh(projectRootDir, hostID);
      throw new Error("Expected getSsh to throw an error");
    } catch (err) {
      expect(err).to.be.an("Error");
      expect(err.message).to.equal("ssh instance is not registerd for the project");
      expect(err.projectRootDir).to.equal(projectRootDir);
      expect(err.id).to.equal(hostID);
    }
  });

  it("should return ssh instance when entry exists in db", ()=>{
    hasEntryStub.returns(true);
    const projectRootDir = "/mock/project/root";
    const hostID = "existingHost";
    const sshInstanceMock = {};
    const hostMap = new Map();
    hostMap.set(hostID, { ssh: sshInstanceMock });
    dbMock.set(projectRootDir, hostMap);

    const result = getSsh(projectRootDir, hostID);
    expect(result).to.equal(sshInstanceMock);
  });
});

describe("#getSshHostinfo", ()=>{
  let hasEntryStub;
  let dbMock;

  beforeEach(()=>{
    hasEntryStub = sinon.stub(_internal, "hasEntry");
    dbMock = new Map();
    dbMock.set("mockProjectDir", new Map([
      ["mockHostID", { hostinfo: { host: "somehost" } }]
    ]));
    sinon.stub(_internal, "db").value(dbMock);
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should throw an error if the hostinfo is not registered", ()=>{
    hasEntryStub.returns(false);

    try {
      getSshHostinfo("mockProjectDir", "unregisteredID");
      throw new Error("Expected getSshHostinfo to throw an error");
    } catch (err) {
      expect(err.message).to.equal("hostinfo is not registerd for the project");
      expect(err.projectRootDir).to.equal("mockProjectDir");
      expect(err.id).to.equal("unregisteredID");
    }
  });

  it("should return hostinfo object if the entry exists", ()=>{
    hasEntryStub.returns(true);

    const result = getSshHostinfo("mockProjectDir", "mockHostID");
    expect(result).to.deep.equal({ host: "somehost" });
  });
});

describe("SSH password and passphrase", ()=>{
  it("should have no function to read a kept password or passphrase", ()=>{
    expect(sshManager).to.not.have.any.keys("getSshPW", "getSshPH");
  });
});

describe("#removeSsh", ()=>{
  let dbMock;

  beforeEach(()=>{
    dbMock = new Map();
    sinon.stub(_internal, "db").value(dbMock);
  });
  afterEach(()=>{
    sinon.restore();
  });

  it("should return immediately if db does not have projectRootDir", ()=>{
    removeSsh("notExistsDir");
    expect(dbMock.has("notExistsDir")).to.be.false;
  });

  it("should clear the map if it is empty and the projectRootDir is found", ()=>{
    const projectRootDir = "emptyDir";
    dbMock.set(projectRootDir, new Map());

    removeSsh(projectRootDir);

    expect(dbMock.get(projectRootDir).size).to.equal(0);
  });

  it("should disconnect all non-storage entries and clear db if no storage entries exist", ()=>{
    const projectRootDir = "noStorageDir";
    const disconnectMock = sinon.stub();
    const mapForDir = new Map();
    mapForDir.set("hostA", { isStorage: false, ssh: { disconnect: disconnectMock } });
    mapForDir.set("hostB", { isStorage: false, ssh: { disconnect: disconnectMock } });
    dbMock.set(projectRootDir, mapForDir);

    removeSsh(projectRootDir);

    expect(disconnectMock.callCount).to.equal(2);
    expect(dbMock.get(projectRootDir).size).to.equal(0);
  });

  it("should skip disconnect for storage entries and not clear the map if any storage is found", ()=>{
    const projectRootDir = "withStorageDir";
    const storageDisconnectMock = sinon.stub();
    const normalDisconnectMock = sinon.stub();
    const mapForDir = new Map();
    mapForDir.set("hostStorage", { isStorage: true, ssh: { disconnect: storageDisconnectMock } });
    mapForDir.set("hostNonStorage", { isStorage: false, ssh: { disconnect: normalDisconnectMock } });
    dbMock.set(projectRootDir, mapForDir);

    removeSsh(projectRootDir);

    expect(storageDisconnectMock.called).to.be.false;
    expect(normalDisconnectMock.calledOnce).to.be.true;
    expect(dbMock.get(projectRootDir).size).to.equal(2);
  });

  //ssh-client-wrapper >= 3.4.6 returns a Promise from disconnect() which is rejected if the
  //master connection can not be closed
  it("should not leave an unhandled rejection when disconnect fails", async ()=>{
    const projectRootDir = "disconnectFailDir";
    const mapForDir = new Map();
    mapForDir.set("hostA", { isStorage: false, hostinfo: { host: "hostA" }, ssh: { disconnect: sinon.stub().rejects(new Error("disconnect failed")) } });
    dbMock.set(projectRootDir, mapForDir);
    const uncaught = [];
    const savedListeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", (e)=>{
      uncaught.push(e);
    });

    try {
      removeSsh(projectRootDir);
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
    expect(dbMock.get(projectRootDir).size).to.equal(0);
  });
});

describe("#askPassword", ()=>{
  let emitAllStub;

  beforeEach(()=>{
    emitAllStub = sinon.stub(_internal, "emitAll");
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should resolve with data if the user provides a non-null password", async ()=>{
    emitAllStub.callsFake((clientID, event, hostname, mode, JWTServerURL, callback)=>{
      callback("secretPW");
    });

    const result = await askPassword("dummyClientID", "gfarm", "passphrase", "https://jwt.example.invalid");
    expect(result).to.equal("secretPW");
    expect(emitAllStub.calledOnce).to.be.true;
  });

  it("should reject with an error if the user cancels the password input (data === null)", async ()=>{
    emitAllStub.callsFake((clientID, event, hostname, mode, JWTServerURL, callback)=>{
      callback(null);
    });

    try {
      await askPassword("dummyClientID", "gfarm", "passphrase", "https://jwt.example.invalid");
      expect.fail("Expected askPassword to reject, but it resolved");
    } catch (err) {
      expect(err).to.be.an("error");
      expect(err.message).to.equal("user canceled ssh password prompt");
      expect(err.reason).to.equal("CANCELED");
    }
    expect(emitAllStub.calledOnce).to.be.true;
  });

  it("should reject without asking the client when no JWT server is given", async ()=>{
    for (const mode of ["password", "passphrase"]) {
      for (const url of [undefined, null, ""]) {
        const err = await askPassword("dummyClientID", "host", mode, url).then(()=>{
          return null;
        }, (e)=>{
          return e;
        });
        expect(err).to.be.an("error");
      }
    }
    expect(emitAllStub.notCalled).to.be.true;
  });
});

describe("#createSsh", ()=>{
  let hasEntryStub;
  let addSshStub;
  let askPasswordStub;
  let SshClientWrapperStub;
  let canConnectStub;
  beforeEach(()=>{
    hasEntryStub = sinon.stub(_internal, "hasEntry");
    addSshStub = sinon.stub(_internal, "addSsh");
    askPasswordStub = sinon.stub(_internal, "askPassword");
    canConnectStub = sinon.stub();
    SshClientWrapperStub = sinon.stub(_internal, "SshClientWrapper").callsFake(function () {
      return {
        canConnect: canConnectStub
      };
    });
    sinon.stub(_internal, "verboseSsh").value(false);
  });

  afterEach(()=>{
    sinon.restore();
  });

  it("should return an existing ssh instance if the project has one", async ()=>{
    const dummySshInstance = { dummy: "sshInstance" };
    const projectRootDir = "/test/project";
    const hostinfo = { id: "host-abc" };
    sinon.stub(_internal, "db").value(new Map([[projectRootDir, new Map([[hostinfo.id, { ssh: dummySshInstance, hostinfo }]])]]));

    const result = await createSsh(projectRootDir, "remoteHostTest", hostinfo, "clientXYZ", false);

    expect(result).to.equal(dummySshInstance);
    expect(SshClientWrapperStub.notCalled).to.be.true;
    expect(addSshStub.notCalled).to.be.true;
  });

  it("should refuse a password or passphrase in the host setting without connecting", async ()=>{
    hasEntryStub.returns(false);

    for (const field of ["password", "passphrase"]) {
      const hostinfo = { id: "host-xyz", name: "testHost", [field]: "mySecret" };
      const err = await createSsh("/test/project", "testHost", hostinfo, "cid-0001", false)
        .then(()=>{
          return null;
        }, (e)=>{
          return e;
        });
      expect(err).to.be.an("error");
      expect(err.message).to.include("testHost");
      expect(err.message).to.not.include("mySecret");
    }
    expect(askPasswordStub.notCalled).to.be.true;
    expect(SshClientWrapperStub.notCalled).to.be.true;
    expect(addSshStub.notCalled).to.be.true;
  });

  it("should give ssh callbacks that refuse at once instead of asking for a password or passphrase", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    await createSsh("/test/project", "sampleHost", { id: "host-pswdFunc", name: "sampleHost" }, "client-pswdTest", false);

    const settings = SshClientWrapperStub.firstCall.args[0];
    expect(()=>{
      settings.password();
    }).to.throw("did not accept an SSH key");
    expect(()=>{
      settings.passphrase();
    }).to.throw("protected by a passphrase");
    expect(askPasswordStub.notCalled).to.be.true;
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should tell the user what to do when the host accepts no key", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.rejects(new Error("Permission denied"));

    const err = await createSsh("/test/project", "sampleHost", { id: "host-denied", name: "sampleHost" }, "cid", false)
      .then(()=>{
        return null;
      }, (e)=>{
        return e;
      });
    expect(err).to.be.an("error");
    expect(err.message).to.include("\"sampleHost\" did not accept an SSH key").and.to.include("ssh-add");
    expect(addSshStub.notCalled).to.be.true;
  });

  it("should set ControlPersist if renewInterval is provided", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    const hostinfo = {
      id: "renewTest",
      renewInterval: 10
    };
    await createSsh("/test/project", "renewHost", hostinfo, "cid999", false);

    expect(hostinfo).to.have.property("ControlPersist", 600);
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should set ConnectTimeout if readyTimeout is provided", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    const hostinfo = {
      id: "rtTest",
      readyTimeout: 25000
    };
    await createSsh("/test/proj", "rtHost", hostinfo, "cid-rt", false);

    expect(hostinfo).to.have.property("ConnectTimeout", 25);
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should set sshOpt=['-vvv'] if WHEEL_VERBOSE_SSH is truthy", async ()=>{
    sinon.stub(_internal, "verboseSsh").value(true);
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    const hostinfo = { id: "verboseTest" };
    await createSsh("/vProj", "vHost", hostinfo, "cl-v", false);

    expect(hostinfo).to.have.property("sshOpt");
    expect(hostinfo.sshOpt).to.deep.equal(["-vvv"]);
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should copy username to user and remove username if exist", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    const hostinfo = {
      id: "renameUser",
      username: "testUser"
    };
    await createSsh("/projUser", "hostUser", hostinfo, "cidUser", false);

    expect(hostinfo).to.not.have.property("username");
    expect(hostinfo).to.have.property("user", "testUser");
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should set rcfile to /etc/profile if not present", async ()=>{
    hasEntryStub.returns(false);
    canConnectStub.resolves(true);

    const hostinfo = { id: "rcTest" };
    await createSsh("/projRc", "hostRc", hostinfo, "cidRc", false);

    expect(hostinfo).to.have.property("rcfile", "/etc/profile");
    expect(addSshStub.calledOnce).to.be.true;
  });

  it("should addSsh only if ssh.canConnect succeeds", async ()=>{
    hasEntryStub.returns(false);

    canConnectStub.resolves(true);
    const hostinfoTrue = { id: "trueCase" };
    await createSsh("/testTrue", "trueHost", hostinfoTrue, "cidTrue", false);
    expect(addSshStub.calledOnce).to.be.true;

    addSshStub.resetHistory();
    canConnectStub.resolves(false);
    const hostinfoFalse = { id: "falseCase" };
    const err = await createSsh("/testFalse", "falseHost", hostinfoFalse, "cidFalse", false)
      .then(()=>{
        return null;
      }, (e)=>{
        return e;
      });
    expect(err).to.be.an("error");
    expect(addSshStub.notCalled).to.be.true;
  });

  it("should throw error with appended message if 'Control socket creation failed'", async ()=>{
    hasEntryStub.returns(false);

    const hostinfo = { id: "failCase" };
    const error = new Error("Control socket creation failed");
    canConnectStub.rejects(error);

    try {
      await createSsh("/failProj", "failHost", hostinfo, "cidFail", false);
      throw new Error("Expected createSsh to throw, but it did not");
    } catch (err) {
      expect(err.message).to.include("Control socket creation failed");
      expect(err.message).to.include("you can avoid this error by using SSH_CONTROL_PERSIST_DIR");
    }
  });

  //the cause of the failure must reach the user (it was shown as "ssh connection failed due to
  //unknown reason")
  it("should keep the cause of the failure of canConnect in the error", async ()=>{
    hasEntryStub.returns(false);

    const hostinfo = { id: "failRefused", host: "remote.example", port: 2222 };
    const original = new Error("ssh: connect to host remote.example port 2222: Connection refused");
    original.code = "CONNECTION_REFUSED";
    original.output = "ssh: connect to host remote.example port 2222: Connection refused\r\n";
    canConnectStub.rejects(original);

    let err;
    try {
      await createSsh("/refusedProj", "refusedHost", hostinfo, "cidRefused", false);
    } catch (e) {
      err = e;
    }
    expect(err).to.be.an("error");
    expect(err.message).to.include("ssh connection failed");
    expect(err.message).to.include("refusedHost");
    expect(err.message).to.include("Connection refused");
    expect(err.code).to.equal("CONNECTION_REFUSED");
    expect(err.cause).to.equal(original);
    expect(addSshStub.notCalled).to.be.true;
  });
});

//a refused connection must fail soon (it took about 110 seconds).
//uses the real ssh-client-wrapper and the ssh command of the test environment
describe("#createSsh with a port which refuses the connection", function () {
  this.timeout(30000);
  let port;
  beforeEach(async ()=>{
    //get a free port and close it so that the connection is refused
    const server = net.createServer();
    await new Promise((resolve)=>{
      server.listen(0, "127.0.0.1", resolve);
    });
    port = server.address().port;
    await new Promise((resolve)=>{
      server.close(resolve);
    });
    sinon.stub(_internal, "askPassword").resolves("dummyPassword");
    sinon.stub(_internal, "verboseSsh").value(false);
  });
  afterEach(()=>{
    sinon.restore();
  });
  it("should be rejected within 10 seconds with the cause", async ()=>{
    const hostinfo = { id: "refusedReal", name: "refusedReal", host: "127.0.0.1", port, user: "testuser" };
    const start = Date.now();
    let err;
    try {
      await createSsh("/refusedRealProj", "refusedReal", hostinfo, "cidRefusedReal", false);
    } catch (e) {
      err = e;
    }
    const elapsed = Date.now() - start;
    expect(err).to.be.an("error");
    expect(elapsed).to.be.below(10000);
    expect(err.message).to.include("Connection refused");
    expect(err.code).to.equal("CONNECTION_REFUSED");
  });
});
