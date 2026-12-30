/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import { createRunKey, registerCommand, removeCommand } from "../../../app/agent_relay/core/run_key.mjs";
import { SSHD, startSshd } from "../../testSshd.js";

const HOUR = 3600 * 1000;

//a real sshd of this user with its own folder; the ~/.ssh of the user is not touched
describe("key for one run", function () {
  this.timeout(30000);
  let dir, port, sshd, key;
  let more = [];
  const keys = ()=>{
    return fs.readFileSync(path.join(dir, "authorized_keys"), "utf8");
  };
  const login = (agent, command, extra = [])=>{
    return new Promise((resolve)=>{
      const p = spawn("ssh", ["-F", "none", "-p", port, "-o", `IdentityAgent=${agent}`, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
        "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", "-o", "IdentityFile=none", ...extra, `${os.userInfo().username}@127.0.0.1`, command]);
      let out = "";
      p.stdout.on("data", (d)=>{
        out += d;
      });
      p.stderr.on("data", (d)=>{
        out += d;
      });
      p.on("close", (code)=>{
        return resolve({ code, out });
      });
    });
  };
  //sshd hands its time zone on to a login, and reads the end of a key in that zone
  const loginEnv = { PATH: process.env.PATH, SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 2", ...(process.env.TZ ? { TZ: process.env.TZ } : {}) };
  //refused by the sshd, not for another reason such as no connection
  const refused = async ()=>{
    const r = await login(key.socketPath, "echo in");
    expect(r.code).to.not.equal(0);
    expect(r.out).to.include("Permission denied");
  };
  const sh = (command)=>{
    return spawnSync("sh", ["-c", command], { encoding: "utf8", env: loginEnv });
  };
  const quoted = ()=>{
    return `"${dir}"`;
  };

  before(async function () {
    if (!fs.existsSync(SSHD)) this.skip();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wheel-run-key-test-"));
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, "host")]);
    ({ port, sshd } = await startSshd(dir, path.join(dir, "authorized_keys")));
  });
  after(()=>{
    sshd?.kill();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async ()=>{
    fs.writeFileSync(path.join(dir, "authorized_keys"), "# mine\nssh-ed25519 AAAAother other", { mode: 0o600 }); //no line end
    key = await createRunKey({ name: "wheel-run-test" });
  });
  afterEach(()=>{
    //also after a failure: an open key keeps the test program from ending
    [key, ...more].forEach((k)=>{
      return k.close();
    });
    more = [];
  });

  it("logs in after it is registered and not after it is removed", async ()=>{
    await refused();
    const r = sh(registerCommand(key, Date.now() + HOUR, quoted()));
    expect(r.status, r.stderr).to.equal(0);
    expect(await login(key.socketPath, "echo in")).to.deep.equal({ code: 0, out: "in\n" });
    expect(sh(removeCommand(key, quoted())).status).to.equal(0);
    await refused();
    expect(keys()).to.equal("# mine\nssh-ed25519 AAAAother other\n");
    expect(fs.readdirSync(dir).filter((n)=>{
      return n.startsWith(".wheel");
    })).to.deep.equal([]);
  });
  it("is refused after its end, and from another place", async ()=>{
    expect(sh(registerCommand(key, Date.now() - HOUR, quoted())).status).to.equal(0);
    await refused();
    sh(removeCommand(key, quoted()));
    sh(`SSH_CONNECTION="192.0.2.1 1 2 3"; ${registerCommand(key, Date.now() + HOUR, quoted())}`);
    expect(keys()).to.include("from=\"192.0.2.1\"");
    await refused();
  });
  it("is not registered when the place it is used from is unknown", ()=>{
    const before = keys();
    expect(sh(`unset SSH_CONNECTION; ${registerCommand(key, Date.now() + HOUR, quoted())}`).status).to.not.equal(0);
    expect(keys()).to.equal(before);
  });
  it("cannot forward ports", async ()=>{
    sh(registerCommand(key, Date.now() + HOUR, quoted()));
    const r = await login(key.socketPath, "echo in", ["-o", "ExitOnForwardFailure=yes", "-R", "0:127.0.0.1:1"]);
    expect(r.code).to.not.equal(0);
    expect(r.out).to.include("remote port forwarding failed");
  });
  const startAndEndTogether = async (env)=>{
    more = await Promise.all([1, 2, 3, 4].map((i)=>{
      return createRunKey({ name: `wheel-run-${i}` });
    }));
    const all = (make)=>{
      return Promise.all(more.map((k)=>{
        return new Promise((resolve)=>{
          spawn("sh", ["-c", make(k)], { env }).on("close", resolve);
        });
      }));
    };
    expect(await all((k)=>{
      return registerCommand(k, Date.now() + HOUR, quoted());
    })).to.deep.equal([0, 0, 0, 0]);
    expect(keys().match(/wheel-run-\d/g)).to.have.length(4);
    expect(await all((k)=>{
      return removeCommand(k, quoted());
    })).to.deep.equal([0, 0, 0, 0]);
    expect(keys()).to.equal("# mine\nssh-ed25519 AAAAother other\n");
  };
  it("keeps all keys when several runs start and end together", ()=>{
    return startAndEndTogether(loginEnv);
  });
  it("keeps all keys where mkdir also succeeds for a folder another program has just made", async ()=>{
    //the mkdir of Ubuntu 26.04 (uutils) does so when both start at the same moment. Here it always does, and grep is slow
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const real = (name)=>{
      return execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
    };
    fs.writeFileSync(path.join(bin, "mkdir"), `#!/bin/sh\n${real("mkdir")} "$@" 2>/dev/null || [ -d "$1" ]\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "grep"), `#!/bin/sh\n${real("grep")} "$@"; r=$?; sleep 0.2; exit $r\n`, { mode: 0o755 });
    await startAndEndTogether({ ...loginEnv, PATH: `${bin}:${process.env.PATH}` });
  });
  it("signs nothing but logins, and nothing after it is closed", async ()=>{
    const signer = path.join(dir, "k.pub");
    fs.writeFileSync(signer, key.publicKey);
    const r = await new Promise((resolve)=>{
      const p = spawn("ssh-keygen", ["-Y", "sign", "-f", signer, "-n", "file"], { env: { PATH: process.env.PATH, SSH_AUTH_SOCK: key.socketPath } });
      p.on("close", resolve);
      p.stdin.end("text");
    });
    expect(r).to.not.equal(0);
    sh(registerCommand(key, Date.now() + HOUR, quoted()));
    key.close();
    expect(fs.existsSync(key.socketPath)).to.be.false;
    await refused();
  });
});
