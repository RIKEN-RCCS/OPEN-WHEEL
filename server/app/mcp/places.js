/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Which files of a project an agent may read and write.
 *
 * Only files of the project's own components. Never git's directory (a hook there is a program that
 * WHEEL starts), WHEEL's own records, or anything that is really outside the project. A link counts as
 * the place it leads to. Reading one inside the project is allowed: WHEEL hands over results between
 * components with links. Writing through a link is not: it would change a file of another name.
 */
import path from "node:path";
import fs from "fs-extra";
import { componentJsonFilename, projectJsonFilename } from "../db/db.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";

const RECORDS = [componentJsonFilename, projectJsonFilename, "wheel.log"];
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
//one answer of a tool holds at most this much of a file, and no more is read for it
export const MAX_READ = 1024 * 1024;

export const refuse = (code, message)=>{
  return Object.assign(new Error(message), { code });
};
export const inside = (dir, target)=>{
  return target.startsWith(dir + path.sep);
};
export const outside = (name)=>{
  return refuse("OUTSIDE_PROJECT", `'${name}' leads to a place outside the project. Use a file inside the project; a task can copy the data there.`);
};
const isLink = (name)=>{
  return refuse("IS_LINK", `'${name}' is a link, or lies behind one. Write the file that it leads to, or choose another filename.`);
};

/**@param {string} rel - relative to the project root */
export function assertNotReserved(rel) {
  const names = rel.split(path.sep);
  if (names.some((name)=>{
    return name.toLowerCase() === ".git";
  }))
    throw refuse("RESERVED_FILE", "The .git directory belongs to WHEEL and is neither read nor written here. Use project_save to save, and .gitignore to leave files out.");
  const last = names.at(-1);
  if (RECORDS.includes(last.toLowerCase()))
    throw refuse("RESERVED_FILE", `${last} is WHEEL's own record and is not read or written as a file by an AI agent. Use workflow_get, project_status or component_log to read, and the workflow operations to change.`);
}

/**Real path of root and target. A link that leads nowhere is an ENOENT, as a missing file. */
export async function realPlace(root, target, name) {
  const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
  if (real !== realRoot && !inside(realRoot, real))
    throw outside(name);
  assertNotReserved(path.relative(realRoot, real));
  return real;
}

/**
 * The components of a project, after a check that all of them are inside it. WHEEL only makes such
 * projects, but one can come from elsewhere, and WHEEL would then read and write at those places.
 * @param {string} root - project root
 * @returns {Promise<Map<string, string>>} component ID -> absolute path of its folder
 */
export async function componentDirs(root) {
  root = path.resolve(root);
  const { componentPath } = await getProjectJson(root);
  const realRoot = await fs.realpath(root);
  const dirs = new Map();
  await Promise.all(Object.entries(componentPath).map(async ([id, rel])=>{
    const dir = path.resolve(root, rel);
    dirs.set(id, dir);
    let ok = (dir === root || inside(root, dir)) && !/(^|[\\/])\.git([\\/]|$)/i.test(rel);
    //a component that is gone is WHEEL's to report
    for (const file of ok ? [dir, path.join(dir, componentJsonFilename)] : []) {
      const real = await fs.realpath(file).catch(()=>{
        return null;
      });
      ok &&= real === null || real === realRoot || inside(realRoot, real);
    }
    if (!ok)
      throw refuse("OUTSIDE_PROJECT", `The folder of component '${id}' is not inside the project, so nothing was read or changed. Leave this project alone and tell the user, who has to check where it comes from.`);
  }));
  return dirs;
}

/**The folder of one component; the error says what to do about a wrong ID. */
export async function componentDir(root, id) {
  const dir = (await componentDirs(root)).get(id);
  if (!dir)
    throw refuse("NO_SUCH_COMPONENT", `component '${id}' does not exist in this project; call workflow_get to list component IDs`);
  return dir;
}

export function inComponent(dir, filename) {
  const target = path.resolve(dir, filename);
  if (!inside(dir, target))
    throw refuse("INVALID_FILENAME", "filename must stay inside the component directory: give a path relative to it, without '..'");
  return target;
}

/**
 * A file that an agent wants to read.
 * @param {string} root - project root
 * @param {string} dir - component folder, or its copy in a case
 * @param {string} filename - from the agent
 * @returns {Promise<{target: string, read: Function}>} absolute path, and read(max, offset) for its
 *   size and a part of it, never more than MAX_READ
 */
export async function fileToRead(root, dir, filename) {
  const target = inComponent(dir, filename);
  assertNotReserved(path.relative(root, target));
  return { target, read: async (max, offset)=>{
    return readPart(await realPlace(root, target, filename), filename, max, offset);
  } };
}

/**
 * @param {string} real - its real path
 * @param {string} name - for messages
 * @param {number} max - bytes
 * @param {number} [offset] - where to begin; negative: so many bytes before the end
 * @returns {Promise<{size: number, begin: number, part: Buffer}>} size of the file, where the part begins, and the part
 */
async function readPart(real, name, max, offset = 0) {
  if (!(await fs.stat(real)).isFile())
    throw refuse("NOT_A_FILE", `'${name}' is not a regular file. Give the name of a file in it.`);
  const file = await fs.promises.open(real, fs.constants.O_RDONLY | NO_FOLLOW);
  try {
    const { size } = await file.stat();
    const begin = Math.min(size, Math.max(0, offset < 0 ? size + offset : offset));
    const part = Buffer.alloc(Math.min(size - begin, max, MAX_READ));
    let length = 0;
    while (length < part.length) {
      const { bytesRead } = await file.read(part, length, part.length - length, begin + length);
      if (bytesRead === 0)
        break;
      length += bytesRead;
    }
    //do not begin in the middle of a character
    let skip = 0;
    while (begin > 0 && skip < 3 && skip < length && (part[skip] & 0xc0) === 0x80)
      skip++;
    return { size, begin: begin + skip, part: part.subarray(skip, length) };
  } finally {
    await file.close();
  }
}

/**
 * A file that an agent wants to write.
 * @returns {Promise<string>} absolute path, with no link in it below the component folder
 */
export async function fileToWrite(root, dir, filename) {
  const target = inComponent(dir, filename);
  assertNotReserved(path.relative(root, target));
  const realDir = await realPlace(root, dir, filename);
  for (let at = target; at !== dir; at = path.dirname(at)) {
    const found = await fs.lstat(at).catch((err)=>{
      if (err.code === "ENOENT" || err.code === "ENOTDIR")
        return null;
      throw err;
    });
    if (!found)
      continue;
    const real = await fs.realpath(at).catch(()=>{
      return null;
    });
    if (real !== null && !inside(realDir, real))
      await realPlace(root, at, filename);
    if (real !== path.join(realDir, path.relative(dir, at)))
      throw isLink(filename);
    if (at === target ? !found.isFile() : !found.isDirectory())
      throw refuse("NOT_A_FILE", `'${filename}' cannot be written: ${at === target ? "it" : "a part of its path"} is there already and is not a ${at === target ? "file" : "directory"}. Choose another filename.`);
    break;
  }
  return target;
}

export async function writeInPlace(target, content) {
  await fs.ensureDir(path.dirname(target));
  const { O_WRONLY, O_CREAT, O_TRUNC } = fs.constants;
  await fs.writeFile(target, content, { flag: O_WRONLY | O_CREAT | O_TRUNC | NO_FOLLOW });
}

/**
 * Names that WHEEL turns into paths during a run: input and output files. At a run WHEEL deletes and
 * links the input files at these places. It fills in templates first, so only variables are allowed in
 * them here, and collab_core/runPlaces.js checks the filled-in name.
 */
export function assertFileName(name) {
  const plain = name.replace(/\{\{\s*[A-Za-z_]\w*\s*\}\}/g, "x");
  if (/\{[{%#]/.test(plain))
    throw refuse("INVALID_FILENAME", `'${name}': write only the name of one variable between double brackets, as in {{ WHEEL_CURRENT_INDEX }}`);
  if (/^(?:[\\/]|[A-Za-z]:)/.test(plain) || plain.split(/[^\w.-]+/).includes(".."))
    throw refuse("INVALID_FILENAME", `'${name}': file names must stay inside the component directory: give a relative name without '..'`);
  assertNotReserved(path.normalize(name));
}

/**The content of a file that is named in a component's settings, for example of a study. */
export async function readProjectFile(root, file) {
  const name = path.basename(file);
  const { size, part } = await readPart(await realPlace(root, file, name), name, MAX_READ);
  if (size > MAX_READ)
    throw refuse("TOO_LARGE", `'${name}' is larger than ${MAX_READ} bytes`);
  return part.toString("utf8");
}
