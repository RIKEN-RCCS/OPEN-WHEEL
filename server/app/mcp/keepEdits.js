/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Run again without losing what was changed after the last run.
 *
 * WHEEL's clean resets the project to the last commit, so it takes back the results of a run and
 * every edit made since. Here the edits become a commit first. WHEEL stages every edit in git and
 * nothing that a run writes, except where an edit saves a component file that the run had written:
 * then the states of the run are in the same file, and they are left out of the commit. Saved files that
 * somebody changed without WHEEL (runFiles.js) are taken from the disk.
 */
import path from "node:path";
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { componentJsonFilename, projectJsonFilename } from "../db/db.js";

//Written by a run, or by WHEEL next to another change.
const NOT_AN_EDIT = {
  [projectJsonFilename]: ["state", "mtime", "readOnly", "exportInfo"],
  [componentJsonFilename]: ["state", "jobID", "jobStatus", "rt", "checkerRt", "submission", "currentIndex", "prevIndex",
    "numTotal", "numFinished", "numFailed", "initialized", "restarting", "ancestorsName", "ancestorsType", "originalName",
    "instanceDirSeparator", "parentName", "parentType", "projectRootDir", "workingDir", "remotehostID", "remoteTempDir",
    "remoteWorkingDir", "remoteRootWorkingDir", "projectStartTime", "dispatchedTime", "preparedTime", "startTime", "endTime",
    "jobSubmittedTime", "jobStartTime", "jobEndTime"]
};
const runFields = (file)=>{
  return NOT_AN_EDIT[path.basename(file)];
};

function git(root, args, { input, env } = {}) {
  return new Promise((resolve, reject)=>{
    const child = execFile("git", args, { cwd: root, maxBuffer: 1 << 28, env: { ...process.env, ...env } }, (err, stdout)=>{
      return err ? reject(err) : resolve(stdout);
    });
    child.stdin.on("error", ()=>{}); //git has ended without reading; its exit code says why
    child.stdin.end(input);
  });
}

/**Component and project files as they are staged and as they were committed. */
function reader(root) {
  const read = new Map();
  const json = (name)=>{
    if (!read.has(name))
      read.set(name, git(root, ["show", name]).then(JSON.parse, ()=>{ return null; }));
    return read.get(name);
  };
  const place = async (tree, id)=>{
    const dir = (await json(`${tree}:${projectJsonFilename}`))?.componentPath?.[id];
    return dir === undefined ? null : json(`${tree}:${path.posix.join(dir, componentJsonFilename)}`);
  };
  return {
    json,
    //a renamed component is in another folder than before
    committed: async (file, now)=>{
      return await json(`HEAD:${file}`) ?? (path.basename(file) === componentJsonFilename ? place("HEAD", now?.ID) : null);
    },

    /**whether an outer component gives this environment variable to those inside it */
    inherits: async (component, name, value)=>{
      const seen = new Set();
      for (let id = component.parent; id && !seen.has(id);) {
        seen.add(id);
        const [before, now] = await Promise.all([place("HEAD", id), place("", id)]);
        if ([before, now].some((outer)=>{
          return outer?.env?.[name] === value;
        }))
          return true;
        id = (now ?? before)?.parent;
      }
      return false;
    }
  };
}

/**The staged file without what the run wrote into it. */
async function withoutRun(files, file) {
  const now = await files.json(`:${file}`);
  const before = await files.committed(file, now);
  const edited = { ...now };
  for (const key of runFields(file)) {
    if (before && Object.hasOwn(before, key))
      edited[key] = before[key];
    else
      delete edited[key];
  }
  if (path.basename(file) === componentJsonFilename && now.env) {
    //a run saves the variables of the outer components and of loops with those of the component
    edited.env = {};

    for (const [name, value] of Object.entries(now.env)) {
      if (Object.hasOwn(before?.env ?? {}, name) || !(name.startsWith("WHEEL_") || await files.inherits(now, name, value)))
        edited.env[name] = value;
    }
  }
  return { before, edited };
}

/**
 * Edits since the last commit. States and results are not edits.
 * @param {string} root - project root
 * @returns {Promise<Array<{file: string, change: string, name?: string, fields?: string[]}>>} -
 */
export async function unsavedEdits(root) {
  const words = (await git(root, ["diff", "--cached", "--name-status", "--no-renames", "-z", "HEAD"])).split("\0");
  const files = reader(root);
  const edits = [];
  for (let i = 0; i + 1 < words.length; i += 2) {
    const [status, file] = [words[i], words[i + 1]];
    const change = { A: "added", D: "removed" }[status] ?? "changed";
    if (change !== "changed" || !runFields(file)) {
      edits.push({ file, change });
      continue;
    }
    const { before, edited } = await withoutRun(files, file);
    const fields = [...new Set([...Object.keys(before), ...Object.keys(edited)])].filter((key)=>{
      return !isDeepStrictEqual(before[key], edited[key]);
    });
    if (fields.length > 0)
      edits.push({ file, change, name: edited.name, fields });
  }
  return edits;
}

export const isOutside = (edit)=>{
  return edit.outside_wheel === true;
};
export const isMoved = ({ fields })=>{
  return fields?.includes("pos") ?? false;
};
export const onlyMoved = ({ fields })=>{
  return fields?.length === 1 && fields[0] === "pos";
};

//All files whose committed version must say "not-started" and nothing else about a run.
async function filesToReset(root, edits) {
  const names = [projectJsonFilename, `*${componentJsonFilename}`];
  const started = await git(root, ["grep", "--cached", "-z", "-L", "-e", "\"state\": \"not-started\"", "--", ...names]).catch((err)=>{
    if (err.code === 1)
      return ""; //none
    throw err;
  });
  return new Set([...started.split("\0").filter(Boolean), ...edits.filter(({ file, change })=>{
    return change !== "removed" && runFields(file);
  })
    .map(({ file })=>{
      return file;
    })]);
}

/**
 * Commit the edits. The files on disk and the index stay as they are; the reset that follows brings
 * them to this commit.
 * @param {string} root - project root
 * @param {object} what - what to keep
 * @param {Array} what.edits - from unsavedEdits
 * @param {boolean} what.positionsOnly - keep only where components are on the screen
 * @param {string} what.author - who made the edits
 * @returns {Promise<{commit: string, takeBack: Function}|null>} null when there is nothing to commit
 */
export async function commitEdits(root, { edits, positionsOnly, author }) {
  const files = reader(root);
  const index = path.join(root, ".git", `wheel-kept-edits-${process.pid}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await git(root, ["read-tree", positionsOnly ? "HEAD" : (await git(root, ["write-tree"])).trim()], { env });
    const outside = edits.filter(isOutside).map(({ file })=>{
      return `${file}\0`;
    });
    if (outside.length > 0)
      await git(root, ["update-index", "--add", "--remove", "-z", "--stdin"], { env, input: outside.join("") });
    const changed = [];
    const moved = edits.filter(isMoved).map(({ file })=>{
      return file;
    });
    for (const file of positionsOnly ? moved : await filesToReset(root, edits)) {
      const { before, edited } = await withoutRun(files, file);
      const content = positionsOnly ? { ...before, pos: edited.pos } : { ...edited, state: "not-started", ...(edited.readOnly && { readOnly: false }) };
      const blob = await git(root, ["hash-object", "-w", "--stdin"], { input: JSON.stringify(content, null, 4) + "\n" });
      changed.push(`100644 ${blob.trim()}\t${file}\0`);
    }
    await git(root, ["update-index", "-z", "--index-info"], { env, input: changed.join("") });
    const tree = (await git(root, ["write-tree"], { env })).trim();
    const [head, same] = (await git(root, ["rev-parse", "HEAD", "HEAD^{tree}"])).split("\n");
    if (tree === same)
      return null;
    const list = edits.filter((edit)=>{
      return !positionsOnly || isMoved(edit);
    }).map(({ file, change, fields })=>{
      return `${change}: ${file}${fields ? ` (${positionsOnly ? "pos" : fields.join(", ")})` : ""}`;
    });
    const name = author.replace(/[<>\p{Cc}]/gu, " ").trim() || "unknown";
    const commit = (await git(root, ["commit-tree", tree, "-p", head, "-F", "-"], {
      env: { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: "wheel@example.com" },
      input: `edits kept before a new run\n\n${list.join("\n")}\n`
    })).trim();
    await git(root, ["update-ref", "-m", "wheel: edits kept before a new run", "HEAD", commit, head]);
    const takeBack = git.bind(null, root, ["update-ref", "HEAD", head, commit]);
    return { commit: commit.slice(0, 12), takeBack };
  } finally {
    await rm(index, { force: true });
    await rm(index + ".lock", { force: true });
  }
}
