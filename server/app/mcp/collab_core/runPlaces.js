/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Where a run may read and write. No WHEEL imports.
 *
 * Names of files in a component's settings become paths during a run, after WHEEL has filled in
 * variables and study parameters. Only then is it known where they lead. WHEEL's own code asks here
 * right before it deletes, copies, links or writes, so this holds for every project, whoever made it.
 */
import fs from "node:fs";
import path from "node:path";

const RECORDS = ["cmp.wheel.json", "prj.wheel.json"];

/**@returns {boolean} - whether a file of this name belongs to WHEEL or git and is never delivered on its own */
export const isReservedName = (name)=>{
  return name === ".git" || RECORDS.includes(name);
};

export class OutsideComponent extends Error {
  constructor(target, folder) {
    super(`'${path.basename(target)}' (from the settings of '${path.basename(folder)}') is not a place for files inside the folder of that component. The run was ended before anything was written there. Correct the file name.`);
    this.code = "OUTSIDE_COMPONENT";
  }
}

function realpath(file) {
  try {
    return fs.realpathSync(file);
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR")
      return null;
    throw err;
  }
}
const isLink = (file)=>{
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
};
const isBelow = (folder, target)=>{
  const rel = path.relative(folder, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

/**
 * @param {string} folder - of the component, or of its copy for one case
 * @param {string} target - the place that a name in the settings leads to
 * @param {"read"|"replace"|"write"} how - read: by its name only, because WHEEL hands over files with
 *   links. replace: a link at the target itself is replaced, but none on the way to it may lead out,
 *   and the folder of a component is not replaced.
 *   write: a link at the target would be followed, so it may not lead out either
 * @param {boolean} [orFolder] - the folder itself will do, for names such as "./"
 * @returns {string} target
 */
export function within(folder, target, how, orFolder = false) {
  if (path.relative(folder, target) === "" && orFolder)
    return target;
  if (!isBelow(folder, target))
    throw new OutsideComponent(target, folder);
  if (how === "read")
    return target;
  const names = path.relative(folder, target).split(path.sep);
  if (names.includes(".git") || isReservedName(names.at(-1)))
    throw new OutsideComponent(target, folder);
  const realFolder = realpath(folder);
  if (realFolder === null)
    return target; //nothing there yet that could lead away

  for (let at = how === "write" ? target : path.dirname(target); at !== folder && isBelow(folder, at); at = path.dirname(at)) {
    const real = realpath(at);
    if (real === null && !isLink(at))
      continue;
    if (real === null || !isBelow(realFolder, real))
      throw new OutsideComponent(target, folder);
    break;
  }
  if (how === "replace" && fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory() && fs.existsSync(path.join(target, RECORDS[0])))
    throw new OutsideComponent(target, folder);
  return target;
}

/**@returns {boolean} - whether target is a place in folder where something may be replaced */
export function mayReplace(folder, target) {
  try {
    within(folder, target, "replace");
    return true;
  } catch (err) {
    if (err instanceof OutsideComponent)
      return false;
    throw err;
  }
}

/**
 * Every case of a study runs in a folder of its own beside the study, which the run overwrites and may
 * delete afterwards. Call before the first case is made.
 * @param {string} root - project folder
 * @param {object} componentPath - ID -> relative path, from the project JSON
 * @param {string} folder - of the case
 * @param {string} id - of the study
 */
export function assertCaseFolder(root, componentPath, folder, id) {
  const names = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  let owner;
  if (names.includes(RECORDS[0]))
    owner = JSON.parse(fs.readFileSync(path.join(folder, RECORDS[0]), "utf8")).ID;
  const registered = Object.values(componentPath).some((rel)=>{
    return path.resolve(root, rel) === path.resolve(folder);
  });
  if (!registered && (names.length === 0 || owner === id))
    return;
  throw Object.assign(new Error(`The study needs the folder '${path.relative(root, folder)}' for one of its cases, but it is already there and belongs to something else. The study was not started. Rename one of them.`), { code: "CASE_FOLDER_TAKEN" });
}

/**
 * A component's folder is found by its name. WHEEL gives only names without separators, but a
 * project can come from elsewhere.
 */
export function assertPlainNames(component, parent) {
  for (const key of ["name", "originalName"]) {
    const name = component[key];
    if (key in component && (typeof name !== "string" || ["", ".", ".."].includes(name) || /[\\/\0]/.test(name)))
      throw new OutsideComponent(String(name), parent);
  }
  if (component.instanceDirSeparator && !/^_+$/.test(component.instanceDirSeparator))
    throw new OutsideComponent(component.instanceDirSeparator, parent);
}
