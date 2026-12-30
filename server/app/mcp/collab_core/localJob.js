/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Optional, Linux only. The operator supplies a trusted local Apptainer image.
//Never retry a failed container launch on the host.
import fs from "node:fs";
import path from "node:path";
import { within } from "./runPlaces.js";
import { shellPath } from "./withoutShell.js";

function relativeChild(parent, child) {
  const relative = path.relative(parent, child);
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
    throw new Error("Job path outside its working tree");
  }
  return relative;
}

//A shell launched for a local script may outlive its parent shell's SIGTERM.
//Only signal groups created here while their original child is still live.
const localGroups = new WeakSet();

export function stopLocalJob(child) {
  if (!localGroups.has(child))
    return child.kill();
  if (child.exitCode !== null || child.signalCode !== null)
    return false;

  try {
    return process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH")
      throw error;
    return false;
  }
}

export function spawnJob(spawn, root, script, args, options, grouped = false) {
  const image = process.env.WHEEL_JOB_IMAGE;
  if (image === undefined) {
    if (options.shell)
      script = shellPath(script);
    if (!grouped || process.platform !== "linux")
      return spawn(script, args, options);
    const child = spawn(script, args, { ...options, detached: true });
    if (Number.isInteger(child.pid) && child.pid > 1)
      localGroups.add(child);
    return child;
  }
  if (!path.isAbsolute(image))
    throw new Error("An absolute local job image path is required");
  const trusted = fs.realpathSync(image);
  const work = fs.realpathSync(options.cwd);
  if (/[:,\r\n]/.test(work))
    throw new Error("Unsupported job mount path");
  relativeChild(fs.realpathSync(root), work);
  const entry = relativeChild(work, fs.realpathSync(script));
  if (!entry)
    throw new Error("Job script required");
  const env = { PATH: "/usr/bin:/bin" };
  for (const [key, value] of Object.entries(options.env)) {
    if (/^(?:APPTAINER|SINGULARITY|HOME$|PATH$|SHELL$)/i.test(key))
      continue;
    env["APPTAINERENV_" + key] = value;
  }
  const command = ["exec", "--containall", "--cleanenv", "--no-eval", "--no-mount", "home,cwd,hostfs,bind-paths", "--net", "--network", "none", "--bind", work + ":/work", "--pwd", "/work", trusted, "/work/" + entry, ...args];
  //Do not use the operator's real home or the job tree for launcher settings.
  const home = fs.mkdtempSync("/tmp/wheel-launch-");
  const cleanup = ()=>{
    return fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    const child = spawn("/usr/bin/apptainer", command, { ...options, cwd: home, shell: false, env: { ...env, HOME: home } });
    child.once("close", cleanup);
    return child;
  } catch (err) {
    cleanup();
    throw err;
  }
}

//A host symlink to the upstream task cannot resolve inside /work.
//Support regular files only and replace stale inputs without following them.
export async function deliverJobFile(deliver, root, recipe, src, dst) {
  if (process.env.WHEEL_JOB_IMAGE === undefined) {
    //the source may be anywhere: a person can hand a data set to a task by its absolute path
    within(recipe.dstRoot, dst, "replace");
    return deliver(src, dst, recipe.forceCopy);
  }
  const project = fs.realpathSync(root);
  const from = fs.realpathSync(recipe.srcRoot);
  const to = fs.realpathSync(recipe.dstRoot);
  relativeChild(project, from);
  relativeChild(project, to);
  relativeChild(from, fs.realpathSync(src));
  relativeChild(to, fs.realpathSync(path.dirname(dst)));
  if (!fs.lstatSync(src).isFile())
    throw new Error("Contained jobs require regular file inputs");
  within(recipe.dstRoot, dst, "replace");
  const temp = await fs.promises.mkdtemp(path.join(path.dirname(dst), ".wheel-input-"));
  try {
    const staged = path.join(temp, "data");
    await fs.promises.copyFile(src, staged, fs.constants.COPYFILE_EXCL);
    await fs.promises.rename(staged, dst);
    return { type: "copy", src, dst };
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true });
  }
}
