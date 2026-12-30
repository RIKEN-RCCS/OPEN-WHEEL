/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import path from "node:path";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "fs-extra";

//setup test framework
import * as chai from "chai";
const expect = chai.expect;
import sinon from "sinon";

//testee
import { runProject } from "../../../app/core/projectController.js";

//helper functions
import { remoteHost } from "../../../app/db/db.js";
import { eventEmitters } from "../../../app/core/global.js";
import { _internal as jobManager } from "../../../app/core/jobManager.js";
import { addSsh, removeSsh } from "../../../app/core/sshManager.js";
import { createNewProject } from "../../../app/core/projectOperations.js";
import { createNewComponent } from "../../../app/core/componentOperations.js";
import { addLink } from "../../../app/core/componentLinks.js";
import { updateComponentProperty } from "../../testUtil.js";

//Jobs from submission to the end of the project (old Cypress E2E: tutorialAdvancedJobScheduler and
//executeRemoteHost). The remote host is a directory of this machine, and pjsub and pjstat are small
//scripts which really run the job scripts, so that no job scheduler is needed. Options and messages
//are those of the "Fugaku" setting in app/db/jobScheduler.json.
const testDirRoot = path.resolve("WHEEL_TEST_TMP");
const projectRootDir = path.join(testDirRoot, "testProject.wheel");
const remoteDir = path.join(testDirRoot, "remote");
const binDir = path.join(testDirRoot, "bin");
const jobsDir = path.join(testDirRoot, "jobs");
const host = { id: "schedulerHost", name: "schedulerHost", host: "localhost", path: remoteDir, jobScheduler: "Fugaku", queue: [""], numJob: 5, execInterval: 0, statusCheckInterval: 0.2, useBulkjob: true, useStepjob: true };

const pjsub = `#!/bin/bash
echo "$*" >> ${jobsDir}/submitted
script="\${@: -1}"; sparam=""; kind=normal
while [ $# -gt 1 ]; do
  case "$1" in --bulk) kind=bulk;; --step) kind=step;; --sparam) sparam="$2"; shift;; esac
  shift
done
result(){ if [ "$1" = 0 ]; then echo "$2 EXT 0 0"; else echo "$2 EXT $1 0"; fi; }
case $kind in
bulk)
  id=$((100 + $(wc -l < ${jobsDir}/submitted)))
  for n in $(seq \${sparam%-*} \${sparam#*-}); do
    PJM_BULKNUM=$n "$script" > /dev/null 2>&1; result $? "$id[$n]" >> ${jobsDir}/$id
  done;;
step)
  name=$(sed 's/.*jnam=\\([^,]*\\).*/\\1/' <<< "$sparam"); sn=$(sed 's/.*sn=\\([^,]*\\).*/\\1/' <<< "$sparam")
  chain=${jobsDir}/chain_$name; id="100_$sn"
  if [ -e $chain ] && [[ "$sparam" == *"sd=ec=="* ]] && [ "$(cat $chain)" = "\${sparam##*sd=ec==}" ]; then
    echo "$id CCL 0 6" > ${jobsDir}/$id
  else
    "$script" > /dev/null 2>&1; rt=$?; echo $rt > $chain; result $rt $id > ${jobsDir}/$id
  fi;;
*)
  id=$((100 + $(wc -l < ${jobsDir}/submitted))); "$script" > /dev/null 2>&1; result $? $id > ${jobsDir}/$id;;
esac
echo "[INFO] PJM 0000 pjsub Job $id submitted."
`;
//the first look at a job finds it running. With -H (finished jobs) the result is shown
const pjstat = `#!/bin/bash
for id in "$@"; do
  [[ "$id" =~ ^[0-9]+(_[0-9]+)?$ ]] || continue
  if [[ " $* " != *" -H "* ]] && [ ! -e ${jobsDir}/$id.seen ]; then
    touch ${jobsDir}/$id.seen; echo "$id RUN"
  else
    cat ${jobsDir}/$id
  fi
done
`;

/**
 * run a command line as the shell of the remote host
 * @param {string} cmd - command line
 * @param {Function} [cb] - called with the output
 * @returns {Promise<number>} - return value
 */
function exec(cmd, cb = ()=>{}) {
  return new Promise((resolve, reject)=>{
    const cp = spawn("bash", ["-c", cmd], { cwd: remoteDir });
    cp.stdout.on("data", (data)=>{
      cb(data.toString());
    });
    cp.stderr.on("data", (data)=>{
      cb(data.toString());
    });
    cp.on("error", reject);
    cp.on("close", resolve);
  });
}

/**
 * copy files as ssh-client-wrapper does: with rsync, the destination directory is made if necessary
 * @param {string[]} src - files or directories, wildcards are allowed
 * @param {string} dst - destination
 * @param {string[]} [opt] - options of rsync
 */
async function copy(src, dst, opt = []) {
  await fs.ensureDir(dst.endsWith("/") ? dst : path.dirname(dst));
  const options = opt.map((e)=>{
    return `'${e.replaceAll("'", "")}'`;
  });
  let output = "";
  const rt = await exec(`rsync -a ${options.join(" ")} ${src.join(" ")} ${dst}`, (data)=>{
    output += data;
  });
  if (rt !== 0) {
    throw new Error(`rsync failed (${rt}): ${output}`);
  }
}
const ssh = {
  exec: (cmd, timeout, cb)=>{
    return exec(cmd, cb);
  },
  execAndGetOutput: async (cmd)=>{
    const output = [];
    const rt = await exec(cmd, (data)=>{
      output.push(...data.split("\n"));
    });
    return { rt, output };
  },
  send: copy,
  recv: copy,
  disconnect: ()=>{}
};

/**
 * make a component with properties and, if given, a script which is run by the component
 * @param {string} dir - directory of the parent component
 * @param {string} type - component type
 * @param {object} props - properties
 * @param {string} [script] - content of the script
 * @returns {Promise<object>} - component
 */
async function make(dir, type, props, script) {
  const component = await createNewComponent(projectRootDir, dir, type, { x: 0, y: 0 });
  if (script) {
    await fs.outputFile(path.join(dir, component.name, "run.sh"), `#!/bin/bash\n${script}\n`);
    await updateComponentProperty(projectRootDir, component.ID, "script", "run.sh");
  }
  for (const [prop, value] of Object.entries(props)) {
    await updateComponentProperty(projectRootDir, component.ID, prop, value);
  }
  return component;
}

/**
 * state of a component after the run
 * @param {string[]} names - names of the component and its ancestors
 * @returns {Promise<string>} - state
 */
async function stateOf(...names) {
  return (await fs.readJson(path.join(projectRootDir, ...names, "cmp.wheel.json"))).state;
}

/**
 * options of the submitted jobs
 * @returns {Promise<string[]>} - command lines without the name of the command
 */
async function submitted() {
  return (await fs.readFile(path.join(jobsDir, "submitted"), "utf8")).trim().split("\n");
}

describe("jobs from submission to the end of the project", function () {
  this.timeout(60000);
  const originalPath = process.env.PATH;
  beforeEach(async ()=>{
    await fs.remove(testDirRoot);
    await createNewProject(projectRootDir, "testProject", null, "test", "test@example.com");
    await Promise.all([remoteDir, jobsDir].map((dir)=>{
      return fs.ensureDir(dir);
    }));
    await fs.outputFile(path.join(binDir, "pjsub"), pjsub, { mode: 0o755 });
    await fs.outputFile(path.join(binDir, "pjstat"), pjstat, { mode: 0o755 });
    process.env.PATH = `${binDir}:${originalPath}`;
    remoteHost.data.push({ ...host });
    addSsh(projectRootDir, host, ssh);
    eventEmitters.set(projectRootDir, new EventEmitter());
    //rwatchd runs the command after the end of a job only through ssh. Here it is run on this machine
    const { addRequest, getRequest } = jobManager;
    sinon.stub(jobManager, "addRequest").callsFake(({ finishedHook, ...request })=>{
      const id = addRequest({ ...request, finishedLocalHook: finishedHook });
      getRequest(id).event.prependListener("finished", (e)=>{
        e.finishedHook = e.finishedLocalHook;
      });
      return id;
    });
  });
  afterEach(async ()=>{
    sinon.restore();
    process.env.PATH = originalPath;
    remoteHost.data.splice(remoteHost.data.findIndex((e)=>{
      return e.id === host.id;
    }), 1);
    removeSsh(projectRootDir);
    eventEmitters.delete(projectRootDir);
    await fs.remove(testDirRoot);
  });

  it("should run a bulk job for every bulk number and bring back the files", async ()=>{
    const bulk = await make(projectRootDir, "bulkjobTask", {
      host: host.name, usePSSettingFile: false, startBulkNumber: 1, endBulkNumber: 3, include: ["bulk_*.txt"]
    }, "echo $PJM_BULKNUM > bulk_$PJM_BULKNUM.txt; [ $PJM_BULKNUM != 2 ]");
    expect(await runProject(projectRootDir)).to.equal("finished");
    expect(await stateOf(bulk.name)).to.equal("finished");
    expect((await submitted())[0]).to.include("--bulk --sparam 1-3");

    for (const n of [1, 2, 3]) {
      expect(await fs.readFile(path.join(projectRootDir, bulk.name, `bulk_${n}.txt`), "utf8")).to.equal(`${n}\n`);
    }
    const status = await fs.readFile(path.join(projectRootDir, bulk.name, "subjob_status.wheel.txt"), "utf8");
    expect(status.trim().split("\n")).to.include.members(["RT_1=0", "RT_2=1", "RT_3=0"]);
  });
  it("should fail if all the sub jobs of a bulk job fail", async ()=>{
    const bulk = await make(projectRootDir, "bulkjobTask", { host: host.name, usePSSettingFile: false, startBulkNumber: 0, endBulkNumber: 1 }, "exit 1");
    expect(await runProject(projectRootDir)).to.equal("failed");
    expect(await stateOf(bulk.name)).to.equal("failed");
  });
  it("should run two step jobs one after the other, the second with its dependency", async ()=>{
    const stepjob = await make(projectRootDir, "stepjob", { host: host.name, useJobScheduler: true });
    const stepjobDir = path.join(projectRootDir, stepjob.name);
    const first = await make(stepjobDir, "stepjobTask", { useDependency: false }, "echo first >> ../order");
    const second = await make(stepjobDir, "stepjobTask", { useDependency: true, dependencyForm: "sd=ec==1" }, "echo second >> ../order");
    await addLink(projectRootDir, first.ID, second.ID);
    expect(await runProject(projectRootDir)).to.equal("finished");
    expect(await stateOf(stepjob.name, first.name)).to.equal("finished");
    expect(await stateOf(stepjob.name, second.name)).to.equal("finished");
    const jobs = await submitted();
    expect(jobs).to.have.lengthOf(2);
    expect(jobs[0]).to.include(`--step --sparam jnam=${stepjob.name},sn=0`);
    expect(jobs[1]).to.include(`--step --sparam jnam=${stepjob.name},sn=1,sd=ec==1`);
    const orders = await fs.promises.readdir(remoteDir, { recursive: true });
    const order = orders.find((e)=>{
      return path.basename(e) === "order";
    });
    expect(await fs.readFile(path.join(remoteDir, order), "utf8")).to.equal("first\nsecond\n");
  });
  it("should run remote jobs in a foreach in a workflow, and bring back the file of every turn", async ()=>{
    const workflow = await make(projectRootDir, "workflow", {});
    const workflowDir = path.join(projectRootDir, workflow.name);
    const foreach = await make(workflowDir, "foreach", { indexList: ["a", "b"] });
    const task = await make(path.join(workflowDir, foreach.name), "task", {
      host: host.name, useJobScheduler: true, include: ["out.txt"]
      //a short job: the file has the same size and time as the file of the turn before
    }, "echo $WHEEL_CURRENT_INDEX > out.txt");
    expect(await runProject(projectRootDir)).to.equal("finished");
    expect(await submitted()).to.have.lengthOf(2);

    for (const index of ["a", "b"]) {
      const names = [workflow.name, `${foreach.name}_${index}`, task.name];
      expect(await stateOf(...names)).to.equal("finished");
      expect(await fs.readFile(path.join(projectRootDir, ...names, "out.txt"), "utf8")).to.equal(`${index}\n`);
    }
  });
  it("should not bring back the files which are excluded", async ()=>{
    const task = await make(projectRootDir, "task", {
      host: host.name, useJobScheduler: true, include: ["*.txt"], exclude: ["big.txt"]
    }, "echo 1 > result.txt; echo 2 > big.txt");
    expect(await runProject(projectRootDir)).to.equal("finished");
    const files = await fs.promises.readdir(path.join(projectRootDir, task.name));
    expect(files).to.include("result.txt");
    expect(files).not.to.include("big.txt");
  });
});
