/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * What an agent may set in the properties of a component. WHEEL drops all others without a word, so
 * they are refused here, with the operation that does it.
 *
 *   script, checker, parameterFile   files inside the project
 *   condition, retryCondition        a script file of the component, or a simple expression: WHEEL runs
 *                                    any other text as a JavaScript program inside the server
 *   storagePath on this machine      the project's own folder in WHEEL_MCP_STORAGE_HOME, or one below a
 *                                    folder that the administrator has listed in WHEEL_MCP_STORAGE_FOLDERS
 *
 * People on the screen are not limited by this. A value that is there already may be sent again.
 */
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import fs from "fs-extra";
import { projectList } from "../db/db.js";
import getSchema from "../db/jsonSchemas.js";
import { isValidName } from "../lib/utility.js";
import { isLocal } from "../../../common/checkComponent.js";
import { isSimpleExpression } from "./collab_core/expressions.js";
import { assertNotReserved, inComponent, inside, outside, realPlace, refuse } from "./places.js";

const missing = (err)=>{
  if (err.code === "ENOENT" || err.code === "ENOTDIR")
    return null;
  throw err;
};

function readFolders(name, folders) {
  if (folders.some((folder)=>{
    return !path.isAbsolute(folder) || path.resolve(folder) === path.parse(folder).root;
  }))
    throw new Error(`${name} must be ${name.endsWith("S") ? "absolute paths of folders" : "the absolute path of a folder"}, and not the root of the disk`);
  return folders.map((folder)=>{
    return path.resolve(folder);
  });
}
//Every project has a folder of its own in this one, so that nothing has to be set up.
const [storageHome] = readFolders("WHEEL_MCP_STORAGE_HOME",
  [process.env.WHEEL_MCP_STORAGE_HOME || path.join(process.env.WHEEL_CONFIG_DIR || path.join(os.homedir(), ".wheel"), "storage")]);
//More places, separated as in PATH. None by default.
const storageFolders = readFolders("WHEEL_MCP_STORAGE_FOLDERS", (process.env.WHEEL_MCP_STORAGE_FOLDERS ?? "").split(path.delimiter).filter(Boolean));

/**Where an agent may place a storage, in words. */
export function storageRule(project) {
  return `use ${path.join(storageHome, project)} or a folder in it${storageFolders.length > 0 ? `, or a folder below ${storageFolders.join(", ")}` : ""}; WHEEL makes the folder. `
    + "Not inside the project: a run or project_clean removes the files there";
}

/**
 * @param {string} root - project root
 * @param {string} dir - component folder
 * @param {object} current - component JSON before the change
 * @param {object} [props] - from the agent
 */
export async function assertProperties(root, dir, current, props = {}) {
  assertKept(current, props);
  const given = (key)=>{
    return ![undefined, null, "", current[key]].includes(props[key]);
  };
  for (const key of ["script", "checker", "parameterFile"].filter(given))
    await assertFile(root, dir, String(props[key]));

  for (const key of ["condition", "retryCondition"].filter(given))
    await assertCondition(root, dir, key, String(props[key]));
  await assertStorage(root, current, { ...current, ...props });
}

const LINKS = "use add_link and remove_link with src and dst (is_else: true for the else branch of an if)";
const OPERATIONS = {
  next: LINKS,
  previous: LINKS,
  else: LINKS,
  inputFiles: "use add_input_file, remove_input_file, add_file_link and remove_file_link",
  outputFiles: "use add_output_file, remove_output_file, add_file_link and remove_file_link",
  pos: "use move_component"
};
//completionWarning in tools/workflowOps.js explains these two for a task
const EXPLAINED = ["manualFinishCondition", "condition"];

/**Refuse what WHEEL would not save. The same value as before may be sent again. */
function assertKept(current, props) {
  const known = getSchema(current.type)?.properties ?? {};
  const problems = Object.keys(props).filter((key)=>{
    return !isDeepStrictEqual(props[key], current[key]);
  })
    .flatMap((key)=>{
      if (Object.hasOwn(OPERATIONS, key))
        return [`'${key}' cannot be set through props: ${OPERATIONS[key]}`];
      if (Object.hasOwn(known, key) || (current.type === "task" && EXPLAINED.includes(key)))
        return [];
      return [`'${key}' is no property of ${current.type}${["true", "false", "then"].includes(key) ? `: for the connections of an if, ${LINKS}` : ""}`];
    });
  if (problems.length > 0)
    throw refuse("NOT_A_PROPERTY", `${problems.join(". ")}. Nothing was changed`);
}

/**WHEEL leaves out a name that it does not accept, and saves the rest. */
export function assertName(name) {
  if (!isValidName(name))
    throw refuse("INVALID_NAME", `'${name}' cannot be the name of a component: use letters, digits, _ and - only. Nothing was changed`);
}

/**A script may belong to another component, but not lie outside the project. */
async function assertFile(root, dir, name) {
  const target = path.resolve(dir, name);
  if (!inside(root, target))
    throw outside(name);
  assertNotReserved(path.relative(root, target));
  await realPlace(root, target, name).catch(missing);
}

//As a program these do nothing, in case the file is not there during the run.
const FILE_NAME = /^(?:\.\/)?[\p{L}\p{N}_-]+(?:[./][\p{L}\p{N}_-]+)*$/u;
const SCRIPT_NAME = /^(?:\.\/)?[\p{L}\p{N}_/-]+\.(?:sh|bash|zsh|ksh|csh|tcsh|py|pl|rb|js|mjs|cjs|r|jl|exe|bat|cmd|ps1)$/iu;

async function assertCondition(root, dir, key, text) {
  if (isSimpleExpression(text))
    return;
  if (FILE_NAME.test(text) && !text.includes("--")) {
    const target = inComponent(dir, text);
    const real = await realPlace(root, target, text).catch(missing);
    //the name of a script may come before the file is written
    if (real ? (await fs.stat(real)).isFile() : SCRIPT_NAME.test(text))
      return;
  }
  throw refuse("INVALID_CONDITION", `${key} must be the name of a script file in the component, or a simple expression: numbers, strings, names of environment variables, comparisons, arithmetic, && || ! and brackets. `
    + "Write anything else into a script with write_file and give its filename: exit code 0 means true");
}

/**
 * A storage component copies its input files into this folder and hands out what is there. It is meant to
 * outlive runs, so it has to be outside of all projects.
 */
async function assertStorage(root, current, wanted) {
  const place = wanted.storagePath;
  if (typeof place !== "string" || place === "" || !isLocal(wanted) || (place === current.storagePath && isLocal(current)))
    return;
  const id = projectList.getAll().find((row)=>{
    return row.path === root;
  })?.id ?? "";
  const real = path.isAbsolute(place) ? await futurePlace(path.resolve(place)) : null;
  if (!real || !await isAllowed(real, id) || await isInProjects(real))
    throw refuse("STORAGE_NOT_ALLOWED", `An AI agent may not set this storagePath on this machine: ${storageRule(id)}. For another place, ask the user to set it on the WHEEL screen`);
  //a run needs it to be there
  await fs.ensureDir(real);
}

async function isAllowed(real, id) {
  const own = id && await futurePlace(path.join(storageHome, id));
  if (own && (real === own || inside(own, real)))
    return true;

  for (const folder of storageFolders) {
    const listed = await fs.realpath(folder).catch(missing);
    if (listed && inside(listed, real))
      return true;
  }
  return false;
}

async function isInProjects(real) {
  for (const { path: folder } of projectList.getAll()) {
    const project = await fs.realpath(folder).catch(missing);
    if (project && (real === project || inside(project, real)))
      return true;
  }
  return false;
}

/**The real path that a folder will have: that of the part that exists, and the rest as given. */
async function futurePlace(target) {
  for (let at = target; ; at = path.dirname(at)) {
    const real = await fs.realpath(at).catch(missing);
    if (real)
      return path.join(real, path.relative(at, target));
    //a link that leads nowhere can lead anywhere later
    if (await fs.lstat(at).catch(missing))
      return null;
  }
}
