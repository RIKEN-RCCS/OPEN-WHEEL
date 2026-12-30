/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Undo for a batch of file edits. No WHEEL imports.
 *
 * Before a batch changes a file, the file is copied; a folder that the batch deletes is moved away
 * instead, however large it is. Everything goes into one folder inside git's own directory, where
 * neither git nor the workflow tool looks. Undoing puts these things back in reverse order and touches
 * nothing else: edits in other files are left alone, and nothing is copied that the batch cannot change.
 * A file that somebody has changed since the batch wrote it stays as it is, and the answer names it.
 *
 * Putting back needs no free disk space: when writing fails, the copy itself is moved into place.
 *
 * What cannot be put back now, for example because another program holds git's index, is tried again
 * by finishUndo() before the next edit, save, run or clean, and these are refused until it works.
 *
 * If the server dies in the middle, the batch stays half done, and the originals stay in
 * .git/undo-batch-<random>/<step>/<path in the project>. Nothing puts them back or deletes them by
 * itself, because a person may have edited the files since; unfinishedBatches() finds them. An undo that
 * only git's index was missing for is taken up again after a restart.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const active = new Map(); //project -> undo of the batch that is being applied
const incomplete = new Map(); //project -> undo that could not put everything back yet
const visited = new Set(); //projects that were searched for an incomplete undo of an earlier server
const FOLDER = "undo-batch-";

const gone = (err)=>{
  if (err.code === "ENOENT" || err.code === "ENOTDIR")
    return null;
  throw err;
};
const stats = (file)=>{
  return fs.lstat(file).catch(gone);
};

/**Changes with every write, so that contents are only read when there is something new. */
async function signature(file) {
  const s = await fs.lstat(file, { bigint: true }).catch(gone);
  return s ? [s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join() : "gone";
}

/**Mode and content. */
async function digest(file) {
  const s = await stats(file);
  if (!s?.isFile())
    return s ? "no file" : "gone";
  const hash = createHash("sha256");
  const handle = await fs.open(file, "r");
  try {
    const part = Buffer.alloc(1 << 16);
    for (;;) {
      const { bytesRead } = await handle.read(part, 0, part.length, null);
      if (bytesRead === 0)
        break;
      hash.update(part.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return `${s.mode} ${hash.digest("hex")}`;
}

async function sameFile(a, b) {
  const [left, right] = await Promise.all([stats(a), stats(b)]);
  return Boolean(left?.isFile()) && left.size === right.size && await digest(a) === await digest(b);
}

/**What the folder of a batch says about itself: applying, incomplete (with what is missing) or left. */
async function noteState(dir, state) {
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify(state));
}
async function batchFolders(root) {
  const gitDir = path.join(root, ".git");
  const names = (await fs.readdir(gitDir).catch(gone))?.filter((name)=>{
    return name.startsWith(FOLDER);
  }) ?? [];
  return Promise.all(names.map(async (name)=>{
    const dir = path.join(gitDir, name);
    const state = await fs.readFile(path.join(dir, "state.json"), "utf8").then(JSON.parse)
      .catch(()=>{ return { state: "applying" }; });
    return { dir, ...state };
  }));
}

async function move(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true });

  try {
    await fs.rename(from, to);
  } catch (err) {
    if (err.code !== "EXDEV" || await stats(to))
      throw err;

    try {
      await fs.cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    } catch (failed) {
      await fs.rm(to, { recursive: true, force: true });
      throw failed;
    }
    await fs.rm(from, { recursive: true, force: true });
  }
}

export class FileUndo {
  /**
   * @param {string} root - project folder
   * @param {string} gitDir - git's directory, on the same disk as the project
   * @param {string} index - git's index file
   */
  constructor(root, gitDir, index) {
    Object.assign(this, { root, gitDir, index, dir: null, step: 0, undoing: [], moves: [], creations: [], inOperation: false });

    /*
     * file -> { sign, hash: as the batch wrote it last, batch: it has written it, others: so has somebody
     * else, mine: the batch may write it now }. The files of begin() and of new folders are "mine" in
     * every operation, others only from keep() to written().
     */
    this.files = new Map();
    this.left = new Set();
    this.aside = []; //[{ folder, now }] made by somebody else where one had to be put back
  }

  /**
   * Copy git's index and the files that any operation can change.
   * @param {string[]} files - absolute paths
   * @returns {Promise<FileUndo>} this
   */
  async begin(files) {
    this.dir = await fs.mkdtemp(path.join(this.gitDir, FOLDER));

    try {
      await noteState(this.dir, { state: "applying" });
      if (await stats(this.index))
        await fs.copyFile(this.index, path.join(this.dir, "index"));

      for (const file of files)
        await this.keep(file, true);
    } catch (err) {
      await this.discard();
      throw err;
    }
    this.step = 1;
    active.set(this.root, this);
    return this;
  }

  //----- who changed a file?
  /**Call before each operation. */
  async nextStep() {
    await this.look(false);
    this.step++;
    this.inOperation = true;
  }

  /**Call after each operation: what has changed since nextStep() is the batch's own work. */
  async endStep() {
    await this.look(true);
    this.inOperation = false;
  }

  /**Call right after writing the file given to keep(): whoever changes it from now on is somebody else. */
  async written(file) {
    await this.look(true);
    this.files.get(file).mine = this.files.get(file).always;
  }

  /**
   * Find the files that have changed since the last look.
   * @param {boolean} own - by the batch; otherwise by somebody else
   */
  async look(own) {
    for (const one of this.moves.splice(0)) {
      one.done = !await stats(one.from) && Boolean(await stats(one.to));
      if (one.done)
        this.renamed(one.from, one.to);
    }

    for (const { parent, before, base, names, made } of this.creations.splice(0)) {
      const isNew = (name)=>{
        return !before.has(name) && name.startsWith(base) && /^\d+$/.test(name.slice(base.length));
      };
      for (const dir of (await fs.readdir(parent)).filter(isNew)) {
        made.push(path.join(parent, dir));

        for (const name of names)
          this.files.set(path.join(parent, dir, name), { sign: "gone", mine: true, always: true });
      }
    }
    await Promise.all([...this.files].map(async ([file, seen])=>{
      const sign = await signature(file);
      if (sign === seen.sign)
        return;
      const hash = own || seen.batch ? await digest(file) : undefined;
      if (own && seen.mine)
        Object.assign(seen, { hash, batch: true });
      else if (!seen.batch || hash !== seen.hash)
        seen.others = true;
      seen.sign = sign;
    }));
  }

  /**The files of a folder go with it. */
  renamed(from, to) {
    for (const [file, seen] of [...this.files]) {
      if (!file.startsWith(from + path.sep))
        continue;
      this.files.delete(file);
      this.files.set(to + file.slice(from.length), seen);
    }
  }

  /**false for a file that the batch did not change, or that somebody else has changed, too. */
  mayPutBack(file) {
    const seen = this.files.get(file);
    if (seen?.batch && seen.others)
      this.left.add(path.relative(this.root, file));
    return Boolean(seen?.batch && !seen.others);
  }

  //----- before something is changed
  /**Where an original waits. The path in it tells a person what it is. */
  place(file) {
    const name = path.relative(this.root, file).replace(/(^|[\\/])\.\.(?=[\\/])/g, "$1__");
    return path.join(this.dir, String(this.step), name);
  }

  /**
   * Call before a file is written, whether it exists or not.
   * @param {string} file - absolute path
   * @param {boolean} [always] - any operation may write it, not only this time
   */
  async keep(file, always = false) {
    const seen = this.files.get(file);
    if (seen?.others)
      throw Object.assign(new Error(`'${path.relative(this.root, file)}' was changed by somebody else while the batch was applied. Read it again before you write it`), { code: "FILE_CHANGED" });
    if (!seen)
      this.files.set(file, { sign: await signature(file), always });
    this.files.get(file).mine = true;
    const before = await stats(file);
    if (!before) {
      const folders = [];
      for (let dir = path.dirname(file); !await stats(dir); dir = path.dirname(dir))
        folders.push(dir);
      this.undoing.push([file, ()=>{
        return this.takeOut([file], folders);
      }]);
      return;
    }
    const copy = this.place(file);
    if (await stats(copy))
      return; //the older one counts
    await fs.mkdir(path.dirname(copy), { recursive: true });
    await fs.copyFile(file, copy, constants.COPYFILE_FICLONE);
    this.undoing.push([file, ()=>{
      return this.putBack(file, copy, before);
    }]);
  }

  /**
   * Call before a folder is made whose number is not known yet.
   * @param {string} parent - where
   * @param {string} base - its name is this and a number
   * @param {string[]} names - the files that are written into it
   */
  async willCreate(parent, base, names) {
    const made = [];
    this.creations.push({ parent, base, names, made, before: new Set(await fs.readdir(parent)) });
    this.undoing.push([parent, async ()=>{
      for (const dir of made) {
        const files = names.map((file)=>{
          return path.join(dir, file);
        });
        await this.takeOut(files, [dir]);
      }
    }]);
  }

  /**Call before a folder is renamed. */
  willMove(from, to) {
    const one = { from, to, done: false };
    this.moves.push(one);
    this.undoing.push([from, async ()=>{
      if (!one.done || !await stats(to))
        return;
      await this.makeRoom(from);
      await move(to, from);
      this.renamed(to, from);
    }]);
  }

  /**Move a folder away instead of deleting it. */
  async setAside(dir) {
    const kept = this.place(dir);
    this.undoing.push([dir, async ()=>{
      if (!await stats(kept))
        return;
      await this.makeRoom(dir);
      await move(kept, dir);
      this.renamed(kept, dir);
    }]);
    await move(dir, kept);
    this.renamed(dir, kept);
  }

  //----- back again
  /**Somebody has made a folder of this name again, for example a program that still runs: it gets another name. */
  async makeRoom(dir) {
    if (!await stats(dir))
      return;
    let now = `${dir}_made_meanwhile`;
    for (let n = 2; await stats(now); n++)
      now = `${dir}_made_meanwhile_${n}`;
    await fs.rename(dir, now);
    this.aside.push({ folder: path.relative(this.root, dir), now: path.relative(this.root, now) });
  }

  /**Delete files of the batch, then the folders made for them. A folder with anything else in it stays. */
  async takeOut(files, folders) {
    for (const file of files) {
      if (!this.mayPutBack(file))
        continue;
      await fs.unlink(file).catch(gone);
      this.files.delete(file);
    }

    for (const dir of folders) {
      await fs.rmdir(dir).catch((err)=>{
        if (!["ENOENT", "ENOTDIR", "ENOTEMPTY", "EEXIST"].includes(err.code))
          throw err;
      });
    }
  }

  async putBack(file, copy, before) {
    if (!this.mayPutBack(file) || await sameFile(file, copy))
      return;

    //in place first: that keeps the owner and hard links
    try {
      await fs.copyFile(copy, file);
      if ((await stats(file)).mode !== before.mode)
        await fs.chmod(file, before.mode);
    } catch {
      try {
        await fs.rename(copy, file);
      } catch (err) {
        //half written by us, not by somebody else
        Object.assign(this.files.get(file), { sign: await signature(file), hash: await digest(file) });
        throw err;
      }
    }
    //only the owner can; the content is back in any case
    await fs.utimes(file, before.atime, before.mtime).catch(()=>{});
  }

  /**As git replaces its index: whoever holds index.lock is the only one to write. */
  async restoreIndex() {
    const copy = path.join(this.dir, "index");
    if (!await stats(copy))
      return fs.unlink(this.index).catch(gone);
    if (await sameFile(this.index, copy))
      return undefined;
    const lock = `${this.index}.lock`;
    for (let left = 50; ; left--) {
      try {
        await fs.link(copy, lock);
        break;
      } catch (err) {
        if (err.code !== "EEXIST") {
          //no hard links on this disk
          await fs.copyFile(copy, lock, constants.COPYFILE_EXCL);
          break;
        }
        if (left === 0)
          throw err;
        await delay(100);
      }
    }
    return fs.rename(lock, this.index);
  }

  /**
   * Put everything back as it was before begin(). One failure does not stop the rest.
   * @returns {Promise<string|undefined>} what the caller has to be told
   */
  async undo() {
    active.delete(this.root);
    if (incomplete.get(this.root) !== this) {
      this.undoing.reverse().push([this.index, ()=>{
        return this.restoreIndex();
      }]);
      await this.look(this.inOperation);
      this.inOperation = false;
    } else await this.look(false);
    const failed = [];
    for (const step of this.undoing) {
      try {
        await step[1]();
      } catch {
        failed.push(step);
      }
    }
    this.undoing = failed;
    const folder = path.relative(this.root, this.dir);
    if (failed.length > 0) {
      incomplete.set(this.root, this);
      const names = new Set(failed.map(([file])=>{
        return path.relative(this.root, file) || ".";
      }));
      await noteState(this.dir, { state: "incomplete", index: path.relative(this.root, this.index), names: [...names] }).catch(()=>{});
      throw new Error(`${[...names].join(", ")} could not be put back. This is tried again before the next edit, save, run or clean, which wait for it. The originals are in ${folder}`);
    }
    incomplete.delete(this.root);
    const notes = this.aside.map(({ folder: name, now })=>{
      return `Somebody else made the folder ${name} again while the batch was applied: it is now ${now}, and the one from before the batch is back as ${name}`;
    });
    if (this.left.size > 0) {
      notes.push(`Left as they are, because somebody else changed them while the batch was applied: ${[...this.left].join(", ")}. Their versions from before the batch are in ${folder}`);
      await noteState(this.dir, { state: "left" }).catch(()=>{});
    } else await this.discard();
    return notes.length > 0 ? notes.join(". ") : undefined;
  }

  /**The batch is done or undone: the originals are not needed any more. */
  async discard() {
    if (active.get(this.root) === this)
      active.delete(this.root);
    await fs.rm(this.dir, { recursive: true, force: true }).catch(()=>{});
  }
}

/**
 * Try again what an undo could not put back. Call before anything that edits, saves, runs or cleans.
 * @param {string} root - project folder
 */
export async function finishUndo(root) {
  if (!visited.has(root)) {
    visited.add(root);
    await takeUpAgain(root);
  }
  const undo = incomplete.get(root);
  if (!undo)
    return;
  if (!await stats(undo.dir)) {
    //the project was deleted meanwhile
    incomplete.delete(root);
    return;
  }
  undo.again ??= undo.undo().finally(()=>{
    undo.again = undefined;
  });

  try {
    await undo.again;
  } catch (err) {
    throw Object.assign(new Error(`An earlier batch failed and is not undone completely yet: ${err.message}. Nothing was changed now. `
      + "Another program, for example git, may be using the project: try again in a moment, and tell the user if it stays like this."), { code: "UNDO_INCOMPLETE" });
  }
}

/**After a restart: the undo that was waiting for git's index goes on waiting. Other files are for a person. */
async function takeUpAgain(root) {
  if (incomplete.has(root))
    return;

  for (const { dir, state, index, names } of await batchFolders(root)) {
    if (state !== "incomplete" || names?.length !== 1 || names[0] !== index)
      continue;
    const undo = new FileUndo(root, path.dirname(dir), path.join(root, index));
    undo.dir = dir;
    undo.undoing = [[undo.index, ()=>{
      return undo.restoreIndex();
    }]];
    incomplete.set(root, undo);
  }
}

/**
 * Batches that a server left half done, and that nothing will undo by itself.
 * @param {string} root - project folder
 * @returns {Promise<string[]>} folders with the originals, relative to the project
 */
export async function unfinishedBatches(root) {
  const own = [active.get(root)?.dir, incomplete.get(root)?.dir];
  return (await batchFolders(root)).filter(({ dir, state, index, names })=>{
    return !own.includes(dir) && (state === "applying" || (state === "incomplete" && String(names) !== index));
  }).map(({ dir })=>{
    return path.relative(root, dir);
  });
}

/**
 * For the code that deletes a folder of a project.
 * @param {string} root - project folder
 * @param {string} dir - the folder
 * @returns {Promise<boolean>} true when a batch has taken the folder; false: delete it as always
 */
export async function setAside(root, dir) {
  const undo = active.get(root);
  if (!undo)
    return false;
  await undo.setAside(dir);
  return true;
}
