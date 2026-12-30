/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const SSHD = "/usr/sbin/sshd";

function freePort() {
  return new Promise((resolve)=>{
    const s = net.createServer().listen(0, "127.0.0.1", ()=>{
      const { port } = s.address();
      s.close(()=>{
        return resolve(port);
      });
    });
  });
}

function answers(port) {
  return new Promise((resolve)=>{
    const c = net.connect(port, "127.0.0.1", ()=>{
      c.destroy();
      resolve(true);
    }).on("error", ()=>{
      return resolve(false);
    });
  });
}

/**
 * a real sshd of this user on a free port, for keys only
 * @param {string} dir - folder of the test, with the host key in the file "host"
 * @param {string} authorizedKeys - path of the file with the accepted keys
 * @param {string[]} [more] - more lines for its configuration
 * @returns {Promise<{port: number, sshd: object}>} - kill sshd at the end
 */
export async function startSshd(dir, authorizedKeys, more = []) {
  //started by root, sshd needs this folder; in a container no service has made it
  if (process.getuid() === 0) fs.mkdirSync("/run/sshd", { recursive: true, mode: 0o755 });
  const port = await freePort();
  const config = path.join(dir, "config");
  const lines = [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${dir}/host`, "PidFile none", "UsePAM no", "StrictModes no",
    "PasswordAuthentication no", "KbdInteractiveAuthentication no", `AuthorizedKeysFile ${authorizedKeys}`, ...more];
  //since OpenSSH 9.8, sshd drops the connections of an address after a few refused logins, and these tests have many
  const noPenalties = "PerSourcePenalties no";
  fs.writeFileSync(config, [...lines, noPenalties, ""].join("\n"));
  if (spawnSync(SSHD, ["-t", "-f", config]).status !== 0) fs.writeFileSync(config, [...lines, ""].join("\n"));

  const sshd = spawn(SSHD, ["-D", "-e", "-f", config], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  sshd.stderr.on("data", (d)=>{
    said += d;
  });

  for (let i = 0; i < 50; i++) {
    if (await answers(port)) return { port, sshd };
    await new Promise((r)=>{
      return setTimeout(r, 100);
    });
  }
  sshd.kill();
  //without it, every test that expects a refused login would pass
  throw new Error(`the sshd of this test did not start: ${said}`);
}
