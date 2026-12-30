/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import { createRunKey, registerCommand, removeCommand } from "../../../app/agent_relay/core/run_key.mjs";

const SSHD = "/usr/sbin/sshd";
const HOUR = 3600 * 1000;

//a real sshd of this user with its own folder; the ~/.ssh of the user is not touched
describe("key for one run", function () {
  this.timeout(30000);
  let dir, port, sshd, key;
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
    port = await new Promise((resolve)=>{
      const s = net.createServer().listen(0, "127.0.0.1", ()=>{
        const p = s.address().port;
        s.close(()=>{
          return resolve(p);
        });
      });
    });
    fs.writeFileSync(path.join(dir, "config"), `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nPidFile none\nUsePAM no\nStrictModes no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nAuthorizedKeysFile ${dir}/authorized_keys\n`);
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
    fs.writeFileSync(path.join(dir, "authorized_keys"), "# mine\nssh-ed25519 AAAAother other", { mode: 0o600 }); //no line end
    key = await createRunKey({ name: "wheel-run-test" });
  });
  afterEach(()=>{
    return key.close();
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
  it("keeps all keys when several runs start and end together", async ()=>{
    const more = await Promise.all([1, 2, 3, 4].map((i)=>{
      return createRunKey({ name: `wheel-run-${i}` });
    }));
    const all = (make)=>{
      return Promise.all(more.map((k)=>{
        return new Promise((resolve)=>{
          spawn("sh", ["-c", make(k)], { env: loginEnv }).on("close", resolve);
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
    more.forEach((k)=>{
      return k.close();
    });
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
