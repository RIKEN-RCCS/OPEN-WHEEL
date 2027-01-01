/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The case folders of parameter studies and loops.
 *
 * WHEEL runs every case in a copy of the component, next to the component itself:
 * ps -> ps_n_10, ps_n_20, ... The copies have the component's ID and subComponent: true in their
 * cmp.wheel.json, and they are not in the project's componentPath. Nothing else is taken for one.
 */
import path from "node:path";
import fs from "fs-extra";
import { componentJsonFilename } from "../db/db.js";
import { readJsonGreedy } from "../core/fileUtils.js";

export const CASE_TYPES = ["parameterStudy", "for", "while", "foreach"];
const SHOWN = 20;
const PARAM = "WHEEL_PS_PARAM_";

const failure = (message, code)=>{
  return Object.assign(new Error(message), { code });
};

/**"./ps/calc" -> ["ps", "calc"] */
const parts = (rel)=>{
  return rel.split("/").filter((name)=>{
    return name !== "." && name !== "";
  });
};

/**Names of the folders in parent that can be cases of the component called name. */
async function candidates(root, componentPath, parent, name) {
  const registered = new Set(Object.values(componentPath).map((rel)=>{
    return path.resolve(root, rel);
  }));
  const entries = await fs.readdir(parent, { withFileTypes: true }).catch(()=>{
    return [];
  });
  return entries.filter((e)=>{
    return e.isDirectory() && e.name.startsWith(name + "_") && !registered.has(path.join(parent, e.name));
  })
    .map((e)=>{ return e.name; })
    .sort((a, b)=>{ return a.localeCompare(b, "en", { numeric: true }); });
}

/**The record of one case, or null when the folder is not a case of this component. */
async function caseRecord(dir, id) {
  const c = await readJsonGreedy(path.join(dir, componentJsonFilename)).catch(()=>{
    return null;
  });
  return c?.ID === id && c.subComponent === true ? c : null;
}

function valuesOf(c) {
  if (c.type !== "parameterStudy")
    return { index: c.currentIndex };
  return Object.fromEntries(Object.entries(c.env ?? {}).filter(([key])=>{
    return key.startsWith(PARAM);
  })
    .map(([key, value])=>{ return [key.slice(PARAM.length), value]; }));
}

/**
 * The cases of a study or loop for an agent: how many there are, and the first ones with their values.
 * @param {string} root - project root
 * @param {object} componentPath - ID -> relative path, from the project JSON
 * @param {object} component - its component JSON
 * @returns {Promise<object|undefined>} undefined when there is nothing to tell
 */
export async function listCases(root, componentPath, component) {
  if (!CASE_TYPES.includes(component.type))
    return undefined;
  const names = parts(componentPath[component.ID]);
  const outer = await enclosing(root, componentPath, names);
  if (outer.length > 0) {
    return { inside: outer.at(-1), note: "This runs again in each case of the component named in 'inside'. Its case folders are in those of that component." };
  }
  const parent = path.resolve(root, ...names.slice(0, -1));
  const folders = await candidates(root, componentPath, parent, component.name);
  if (folders.length === 0)
    return undefined;
  const list = [];
  let strangers = 0;
  for (const folder of folders) {
    if (list.length === SHOWN)
      break;
    const c = await caseRecord(path.join(parent, folder), component.ID);
    if (c)
      list.push({ case: folder, folder: path.relative(root, path.join(parent, folder)), values: valuesOf(c), state: c.state });
    else strangers++;
  }
  if (list.length === 0)
    return undefined;
  const count = folders.length - strangers;
  return { count, ...count > list.length && { shown: list.length }, list };
}

/**Names of the studies and loops around a component, outermost first. */
async function enclosing(root, componentPath, names) {
  const found = [];
  for (let i = 1; i < names.length; i++) {
    const dir = path.resolve(root, ...names.slice(0, i));
    const { type } = await readJsonGreedy(path.join(dir, componentJsonFilename));
    if (CASE_TYPES.includes(type))
      found.push(names[i - 1]);
  }
  return found;
}

/**
 * The folder of a component inside one case. The case can be one of the component itself or of a
 * study or loop around it; for a study inside a study both are given, as in "ps_n_10/inner_m_1".
 * @param {string} root - project root
 * @param {object} componentPath - ID -> relative path, from the project JSON
 * @param {string} id - component ID
 * @param {string} [given] - the case
 * @returns {Promise<{dir: string, next: string|undefined}>} absolute path, and an example of a more
 *   exact case when a study or loop on the way has cases that were not chosen from
 */
export async function caseDir(root, componentPath, id, given) {
  const ids = new Map(Object.entries(componentPath).map(([key, rel])=>{
    return [path.resolve(root, rel), key];
  }));
  const wanted = given === undefined ? [] : given.split("/");
  const used = [];
  let next;
  let template = root;
  let dir = root;
  let seen = null;
  for (const name of parts(componentPath[id])) {
    template = path.join(template, name);
    const { type } = await readJsonGreedy(path.join(template, componentJsonFilename));
    if (CASE_TYPES.includes(type)) {
      const folders = await candidates(root, componentPath, dir, name);
      if (wanted.length > 0)
        seen = { name, folders };
      //Compared with what is on disk: a name from the caller never becomes part of a path.
      const folder = folders.find((one)=>{
        return one === wanted[0];
      });
      if (folder && await caseRecord(path.join(dir, folder), ids.get(template))) {
        dir = path.join(dir, folder);
        used.push(wanted.shift());
        continue;
      }
      if (folders.length > 0)
        next ??= [...used, folders[0]].join("/");
    }
    dir = path.join(dir, name);
  }
  if (wanted.length > 0) {
    if (!seen)
      throw failure("This component is not a parameter study or loop, and it is not inside one: leave 'case' out.", "NO_SUCH_CASE");
    const { name, folders } = seen;
    const shown = folders.slice(0, SHOWN).join(", ") + (folders.length > SHOWN ? `, ... (${folders.length} in all)` : "");
    throw failure(`No case '${wanted[0]}' of '${name}'. ${folders.length ? "Cases: " + shown : "There are no case folders: it has not run yet, or its settings delete them"}.`, "NO_SUCH_CASE");
  }
  return { dir, next };
}
