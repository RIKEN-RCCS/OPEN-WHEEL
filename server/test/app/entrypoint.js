/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
//eslint-disable-next-line camelcase
import { execFile as execFile_cb } from "node:child_process";
const execFile = promisify(execFile_cb);
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entrypoint = path.resolve(__dirname, "../../../entrypoint.sh");
const testDirRoot = path.resolve("WHEEL_TEST_TMP_ENTRYPOINT");

//the entrypoint of the container (entrypoint.sh) and the ssh-agent which WHEEL uses.
//npm and ssh-agent are replaced with scripts which record what they got
describe("entrypoint.sh", function () {
  this.timeout(10000);
  const binDir = path.join(testDirRoot, "bin");
  const agentLog = path.join(testDirRoot, "ssh-agent.log");
  let server;

  /**
   * run entrypoint.sh
   * @param {object} env - environment variables to add
   * @returns {Promise<string>} - SSH_AUTH_SOCK given to npm
   */
  async function run(env) {
    const { stdout } = await execFile("bash", [entrypoint], {
      cwd: testDirRoot,
      env: { PATH: `${binDir}:${process.env.PATH}`, HOME: testDirRoot, ...env }
    });
    const line = stdout.split("\n").find((e)=>{
      return e.startsWith("SSH_AUTH_SOCK=");
    });
    return line.slice("SSH_AUTH_SOCK=".length);
  }

  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await fs.ensureDir(binDir);
    await fs.outputFile(path.join(binDir, "npm"), "#!/bin/bash\necho SSH_AUTH_SOCK=${SSH_AUTH_SOCK}\n", { mode: 0o755 });
    await fs.outputFile(path.join(binDir, "ssh-agent"), `#!/bin/bash\necho "$@" >> ${agentLog}\n`, { mode: 0o755 });
  });
  afterEach(async ()=>{
    if (server) {
      await new Promise((resolve)=>{
        server.close(resolve);
      });
      server = null;
    }
  });
  after(async ()=>{
    await fs.remove(testDirRoot);
  });

  //aicshud/WHEEL#1045: the user guide shows how to mount the ssh-agent of the host
  //(-v "${SSH_AUTH_SOCK}:/ssh-agent" -e SSH_AUTH_SOCK=/ssh-agent)
  it("should use the ssh-agent given by SSH_AUTH_SOCK (aicshud/WHEEL#1045)", async ()=>{
    const sock = path.join(testDirRoot, "host-agent.sock");
    server = net.createServer();
    await new Promise((resolve)=>{
      server.listen(sock, resolve);
    });
    expect(await run({ SSH_AUTH_SOCK: sock })).to.equal(sock);
    expect(await fs.pathExists(agentLog)).to.be.false;
  });
  it("should start its own ssh-agent if SSH_AUTH_SOCK is not given", async ()=>{
    expect(await run({})).to.equal("/tmp/wheel-ssh-agent.sock");
    expect(await fs.readFile(agentLog, "utf8")).to.include("-a /tmp/wheel-ssh-agent.sock");
  });
  it("should start its own ssh-agent if the socket of SSH_AUTH_SOCK does not exist", async ()=>{
    expect(await run({ SSH_AUTH_SOCK: path.join(testDirRoot, "none.sock") })).to.equal("/tmp/wheel-ssh-agent.sock");
  });
});
