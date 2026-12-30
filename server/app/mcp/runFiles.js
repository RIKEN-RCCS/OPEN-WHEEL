/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Files that differ from what is saved in git: which are results of a run, and which did
 * somebody put there or change outside of WHEEL?
 *
 * WHEEL's clean deletes files that are not in git and takes back changes of those that are. An agent's
 * clean may only do that with results. What differs when a run starts, and what differs when it ends, is
 * written to .git/wheel-run-files.json:
 *   different before the run, and no result of an earlier run   somebody's
 *   changed after the end of the run, or different since then   somebody's
 *   no record, or a run without an end (server killed)          not known: treated as somebody's
 * What somebody does while a run is active counts as a result of it. Left out: the component and project
 * files, which keepEdits.js looks at, and what only WHEEL makes (status.wheel.txt, links inside the project).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import fs from "fs-extra";

const execGit = promisify(execFile);
const RECORDS = ["cmp.wheel.json", "prj.wheel.json"];
const STATUS = "status.wheel.txt";

async function list(root, ...args) {
  const { stdout } = await execGit("git", args, { cwd: root, maxBuffer: 1 << 28 });
  return stdout.split("\0").filter(Boolean);
}

async function isOwnLink(root, file) {
  const target = path.resolve(path.dirname(file), await fs.readlink(file));
  return target.startsWith(root + path.sep);
}

/**
 * @param {string} root - project root
 * @returns {Promise<Map<string, {saved: boolean, sign: string}>>} file -> whether git has a version of it,
 *   and what changes when somebody writes it. Ignored files are left alone by a clean
 */
async function differing(root) {
  const files = new Map();
  for (const saved of [false, true]) {
    const names = await list(root, ...(saved ? ["diff", "--name-only", "-z"] : ["ls-files", "--others", "--exclude-standard", "-z"]));
    for (const name of names) {
      const file = path.join(root, name);
      const s = await fs.lstat(file).catch(()=>{
        return null;
      });
      if ((!s && !saved) || RECORDS.includes(path.basename(name)))
        continue;
      if (!saved && (path.basename(name) === STATUS || (s.isSymbolicLink() && await isOwnLink(root, file))))
        continue;
      files.set(name, { saved, sign: s ? `${s.ino} ${s.size} ${s.mtimeMs}` : "gone" });
    }
  }
  return files;
}
const signs = (files)=>{
  return Object.fromEntries([...files].map(([name, { sign }])=>{
    return [name, sign];
  }));
};

const recordOf = (root)=>{
  return path.join(root, ".git", "wheel-run-files.json");
};
const readRecord = (root)=>{
  return fs.readJson(recordOf(root)).catch(()=>{
    return null;
  });
};

/**The end of a run and that of a stop can come at the same time: never leave half a file. */
async function writeRecord(root, record) {
  const draft = `${recordOf(root)}.${randomUUID()}`;
  try {
    await fs.writeJson(draft, record);
    await fs.rename(draft, recordOf(root));
  } catch (err) {
    await fs.remove(draft).catch(()=>{});
    throw err;
  }
}

//Runs whose start could not be noted, e.g. on a full disk. The record of an earlier run must not get their end.
const unrecorded = new Set();

/**
 * Call after the commit at the start of a run. A run goes on without a record: an agent's clean asks then.
 * @param {string} root - project root
 */
export async function noteRunStart(root) {
  unrecorded.add(root);

  try {
    const [files, before] = [signs(await differing(root)), await readRecord(root)];
    //a start that failed in its preparation has no end, and leaves the results of the run before it
    const earlier = before?.end ?? before?.earlier ?? {};
    const others = Object.keys(files).filter((name)=>{
      return earlier[name] !== files[name] || before.others.includes(name);
    });
    await writeRecord(root, { others, earlier, end: null });
    unrecorded.delete(root);
  } catch {
    await fs.remove(recordOf(root)).catch(()=>{});
  }
}

/**
 * Call when a run has ended, before anybody is told, and again when what a stop interrupted has ended.
 * @param {string} root - project root
 */
export async function noteRunEnd(root) {
  try {
    const record = await readRecord(root);
    if (record && !unrecorded.has(root))
      await writeRecord(root, { others: record.others, end: signs(await differing(root)) });
  } catch {
    //without an end the files count as somebody's
  }
}

/**
 * What a clean would take from somebody.
 * @param {string} root - project root
 * @returns {Promise<{known: boolean, added: string[], changed: Array<{file: string, change: string}>, all: string[]}>} -
 *   known: false when WHEEL cannot tell results from the rest. added: not in git. changed: different from the
 *   version in git. all: everything that is not in git
 */
export async function filesOfOthers(root) {
  const [files, record] = [await differing(root), await readRecord(root)];
  const known = Boolean(record?.end);
  const found = { known, added: [], changed: [], all: [] };
  for (const [file, { saved, sign }] of files) {
    if (!saved)
      found.all.push(file);
    if (known && !record.others.includes(file) && record.end[file] === sign)
      continue;
    if (saved)
      found.changed.push({ file, change: sign === "gone" ? "removed" : "changed" });
    else found.added.push(file);
  }
  return found;
}
