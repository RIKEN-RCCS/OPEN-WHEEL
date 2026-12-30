/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import SshClientWrapper from "ssh-client-wrapper";
import { endRunKey, loginOfPerson, useRunKey } from "../../../app/agent_relay/runKeys.js";

const SSHD = "/usr/sbin/sshd";

//a real sshd of this user whose home is a folder of the test; the ~/.ssh of the user is not touched
describe("a run with a key of its own", function () {
  this.timeout(60000);
  let dir, home, port, sshd, agent, ssh, saved;
  const file = ()=>{
    return path.join(home, ".ssh", "authorized_keys");
  };
  const keys = ()=>{
    return fs.readFileSync(file(), "utf8");
  };
  const output = async (command)=>{
    return (await ssh.execAndGetOutput(command, 20)).output.join("\n");
  };
  const host = { name: "cluster" };

  /**the browser and the PC of the person go off: no signer, and no connection that is still open */
  const personLeaves = async ()=>{
    agent.kill();
    await new SshClientWrapper({ ...ssh.hostInfo, identityAgent: agent.sock, ControlPersistDir: agent.control }).disconnect();
  };

  before(async function () {
    if (!fs.existsSync(SSHD)) this.skip();
    dir = fs.mkdtempSync("/tmp/wheel-rk-");
    home = path.join(dir, "home");
    fs.mkdirSync(path.join(home, ".ssh"), { recursive: true, mode: 0o700 });

    for (const name of ["host", "person"])
      execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", path.join(dir, name)]);
    port = await new Promise((resolve)=>{
      const s = net.createServer().listen(0, "127.0.0.1", ()=>{
        const p = s.address().port;
        s.close(()=>{
          return resolve(p);
        });
      });
    });
    fs.writeFileSync(path.join(dir, "config"), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nPidFile none\nUsePAM no\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nAuthorizedKeysFile ${file()}\nSetEnv HOME=${home}\n`);
    //an sshd started by root needs this folder; in a container no service has made it
    if (process.getuid() === 0) fs.mkdirSync("/run/sshd", { recursive: true, mode: 0o755 });
    sshd = spawn(SSHD, ["-D", "-e", "-f", path.join(dir, "config")], { stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    sshd.stderr.on("data", (d)=>{
      said += d;
    });
    let up = false;

    for (let i = 0; i < 50 && !up; i++) {
      up = await new Promise((resolve)=>{
        const c = net.connect(port, "127.0.0.1", ()=>{
          c.destroy();
          resolve(true);
        }).on("error", ()=>{
          return resolve(false);
        });
      });
      if (!up) await new Promise((r)=>{
        return setTimeout(r, 100);
      });
    }
    //without it, every test that expects a refused login would pass
    if (!up) throw new Error(`the sshd of this test did not start: ${said}`);
  });
  after(()=>{
    sshd?.kill();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async ()=>{
    saved = { ...process.env };
    process.env.WHEEL_RUN_KEY = "other, cluster";
    const at = fs.mkdtempSync(path.join(dir, "a-"));
    const sock = path.join(at, "s");
    const p = spawn("ssh-agent", ["-D", "-a", sock], { stdio: "ignore" });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r)=>{
      return setTimeout(r, 50);
    });
    execFileSync("ssh-add", ["-q", path.join(dir, "person")], { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: "ignore" });
    agent = { sock, control: at, kill: ()=>{
      return p.kill();
    } };
    fs.writeFileSync(file(), fs.readFileSync(path.join(dir, "person.pub")), { mode: 0o600 });
    ssh = new SshClientWrapper({ host: "127.0.0.1", port, user: os.userInfo().username, identityAgent: sock, ControlPersistDir: at, maxRetry: 0,
      sshOpt: ["-Fnone", "-oStrictHostKeyChecking=no", "-oUserKnownHostsFile=/dev/null", "-oLogLevel=ERROR", "-oBatchMode=yes", "-oIdentityFile=none"] });
    //never go on with the real home of the user
    expect(await output("echo $HOME")).to.equal(home);
  });
  afterEach(async ()=>{
    await ssh.disconnect().catch(()=>{});
    agent.kill();

    for (const name of ["WHEEL_RUN_KEY", "WHEEL_RUN_KEY_HOURS", "WHEEL_AGENT_RELAY"]) {
      if (name in saved) {
        process.env[name] = saved[name];
      } else {
        delete process.env[name];
      }
    }
  });

  it("goes on after the person has left, and takes the key off at the end", async ()=>{
    const before = keys();
    expect(await useRunKey("/project", host, ssh)).to.be.true;
    expect(keys()).to.match(/restrict,from="127\.0\.0\.1",expiry-time="\d{14}" ssh-ed25519 \S+ wheel-run-[0-9a-f]{8}\n$/);
    expect(loginOfPerson(ssh).hostInfo.identityAgent, "a copy straight to another host").to.equal(agent.sock);
    await personLeaves();
    expect(await output("echo still here")).to.equal("still here");
    fs.writeFileSync(path.join(dir, "result"), "42");
    await ssh.send([path.join(dir, "result")], `${home}/`);
    expect(fs.readFileSync(path.join(home, "result"), "utf8")).to.equal("42");
    const { ControlPersistDir } = ssh.hostInfo;
    await ssh.disconnect();
    expect(keys()).to.equal(before);
    expect(fs.existsSync(ControlPersistDir)).to.be.false;
  });
  it("needs no setting while the signer page is in use, and can be turned off", async ()=>{
    const before = keys();
    process.env.WHEEL_AGENT_RELAY = "1";
    process.env.WHEEL_RUN_KEY = "none";
    expect(await useRunKey("/project", host, ssh), "turned off").to.be.false;
    delete process.env.WHEEL_RUN_KEY;
    delete process.env.WHEEL_AGENT_RELAY;
    expect(await useRunKey("/project", host, ssh), "an ssh-agent on the server needs no run key").to.be.false;
    expect(keys()).to.equal(before);
    process.env.WHEEL_AGENT_RELAY = "1";
    expect(await useRunKey("/project", host, ssh), "the default").to.be.true;
    await personLeaves();
    expect(await output("echo still here")).to.equal("still here");
  });
  it("does without the run key only what WHEEL did before: the run ends when the person leaves", async ()=>{
    process.env.WHEEL_RUN_KEY = "other";
    const before = keys();
    expect(await useRunKey("/project", host, ssh)).to.be.false;
    expect(keys()).to.equal(before);
    await personLeaves();
    const answer = await ssh.execAndGetOutput("echo still here", 20).then((r)=>{
      return r.rt;
    }, ()=>{
      return "refused";
    });
    expect(answer).to.not.equal(0);
  });
  it("goes on with the login of the person when the key cannot be registered", async function () {
    if (process.getuid() === 0) this.skip(); //root can write to a read-only folder
    fs.chmodSync(path.join(home, ".ssh"), 0o500);

    try {
      const before = keys();
      const { identityAgent } = ssh.hostInfo;
      expect(await useRunKey("/project", host, ssh)).to.be.false;
      expect(ssh.hostInfo.identityAgent).to.equal(identityAgent);
      expect(keys()).to.equal(before);
      expect(await output("echo still here")).to.equal("still here");
    } finally {
      fs.chmodSync(path.join(home, ".ssh"), 0o700);
    }
  });
  it("takes the line off again when the host does not accept the key", async ()=>{
    process.env.WHEEL_RUN_KEY_HOURS = "1";
    const before = keys();
    const { now } = Date;
    Date.now = ()=>{
      return now() - 2 * 3600 * 1000;
    }; //registered with an end that is already over
    const accepted = await useRunKey("/project", host, ssh).finally(()=>{
      Date.now = now;
    });
    expect(accepted).to.be.false;
    expect(keys()).to.equal(before);
    expect(await output("echo still here")).to.equal("still here");
  });
  it("gives a kept connection back to the person, and the next run a new key", async ()=>{
    const before = keys();
    await useRunKey("/project", host, ssh);
    const first = /wheel-run-\w+/.exec(keys())[0];
    const ending = endRunKey("/project", ssh);
    expect(await useRunKey("/project", host, ssh)).to.be.true; //the next run starts at once
    await ending;
    expect(keys()).to.include("wheel-run-").and.not.include(first);
    await endRunKey("/project", ssh);
    expect(keys()).to.equal(before);
    expect(ssh.hostInfo.identityAgent).to.equal(agent.sock);
    expect(await output("echo still here")).to.equal("still here");
  });
});
