/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { assertEditable } from "../editable.js";

/*
 * Workflow edit operations and the atomic batch applier.
 *
 * People and agents can edit the same workflow at the same time:
 *   - every MCP edit runs inside WHEEL's existing per-project serial edit queue
 *     (enqueueProjectOperation), the same queue the GUI handlers use;
 *   - optimistic concurrency: edits may carry base_revision; a stale revision is
 *     rejected with the list of intervening changes (who/what);
 *   - a batch applies N operations in ONE queue slot and, on any failure, puts back every file
 *     that it changed and git's index (collab_core/fileUndo.js), so neither the GUI nor the agent
 *     ever sees a half-applied batch, and what others did in the folder stays;
 *   - the GUI is notified once per batch via the existing Socket.IO senders, or after
 *     every operation when the caller opts into stepwise display (step_notify_ms).
 */
import path from "node:path";
import fs from "fs-extra";
import { hasMagic } from "glob";
import { z } from "zod/v4";
import { componentJsonFilename, defaultPSconfigFilename, projectJsonFilename } from "../../db/db.js";
import { getProjectJson } from "../../core/projectJsonFileOperator.js";
import { createNewComponent, removeComponent } from "../../core/componentOperations.js";
import { updateComponent, updateComponentPos } from "../../core/updateComponent.js";
import { addLink, removeLink, addFileLink, removeFileLink } from "../../core/componentLinks.js";
import { addInputFile, addOutputFile, removeInputFile, removeOutputFile } from "../../core/componentFiles.js";
import { getComponentDir, readComponentJsonByID, writeComponentJsonByID } from "../../core/componentJsonIO.js";
import { getComponentDefaultName } from "../../core/workflowComponent.js";
import { gitAdd, gitPromise } from "../../core/gitOperator2.js";
import { enqueueProjectOperation } from "../../handlers/workflowEditor.js";
import { flushPendingSaves } from "../../handlers/rapid.js";
import { runAsActor, bumpRevision, guardQueuedEdit, getRevision, announceActivity } from "../revision.js";
import { publishRejection } from "../changeNotice.js";
import { writesSettled } from "../stopWrites.js";
import { assertNotHeld, assertUnchangedSinceRefusal, nextHoldEnd, rememberRefusal } from "../editHold.js";
import { FileUndo } from "../collab_core/fileUndo.js";
import { applyAtomic, stepwiseHooks } from "../collab_core/revisionLog.js";
import { assertFileName, componentDirs, fileToWrite, writeInPlace } from "../places.js";
import { assertName, assertProperties } from "../properties.js";
import { rootComponentID, notifyGui } from "./common.js";
import { tellScreensOfFiles } from "../fileNotice.js";

export const COMPONENT_TYPES = ["task", "if", "for", "while", "foreach", "PS", "workflow", "storage", "source", "viewer", "stepjob", "stepjobTask", "bulkjobTask", "break", "continue"];

export const OperationSchema = z.object({
  op: z.enum(["add_component", "update_component", "move_component", "remove_component", "add_link", "remove_link", "add_file_link", "remove_file_link", "add_input_file", "add_output_file", "remove_input_file", "remove_output_file", "write_file"]),
  ref: z.string().optional()
    .describe("add_component: local name to refer to the new component later in the same batch as '$<ref>'"),
  id: z.string().optional()
    .describe("target component ID or '$<ref>'"),
  type: z.enum(COMPONENT_TYPES).optional(),
  parent_id: z.string().optional()
    .describe("add_component: parent component ID (default: project root)"),
  name: z.string().optional()
    .describe("the component name; add_/remove_input_file and add_/remove_output_file: the file name"),
  pos: z.object({ x: z.number(), y: z.number() }).optional(),
  props: z.record(z.string(), z.any()).optional()
    .describe("component properties to set, e.g. {script:'run.sh', host:'localhost', description:'what it does; people see it in the properties on the screen'}"),
  src: z.string().optional(),
  dst: z.string().optional(),
  is_else: z.boolean().optional()
    .describe("add_link and remove_link from an if: true for the else branch; without it, the branch for a true condition"),
  src_file: z.string().optional(),
  dst_file: z.string().optional(),
  filename: z.string().optional()
    .describe("write_file only: the file to write in the component's folder"),
  content: z.string().optional()
    .describe("write_file only, required: the whole new content; '' makes the file empty")
}).strict();

/**
 * resolve '$ref' to a component ID and check that the ID exists, so the agent gets an
 * actionable message instead of a low-level error from deep inside WHEEL's core
 * @param {object} refs - ref -> ID map of this batch
 * @param {Set<string>} knownIDs - component IDs of the project (kept up to date)
 * @returns {Function} resolver (undefined passes through)
 */
function makeResolver(refs, knownIDs) {
  return (v)=>{
    if (v === undefined || v === null) {
      return v;
    }
    let id = v;
    if (typeof v === "string" && v.startsWith("$")) {
      if (!refs[v.slice(1)]) {
        throw new Error(`unknown ref ${v} (refs defined so far: ${Object.keys(refs).join(", ") || "none"})`);
      }
      id = refs[v.slice(1)];
    }
    if (!knownIDs.has(id)) {
      const err = new Error(`component '${v}' does not exist in this project; call workflow_get to list component IDs`);
      err.code = "NO_SUCH_COMPONENT";
      throw err;
    }
    return id;
  };
}

async function componentIDs(projectRootDir) {
  return new Set(Object.keys((await getProjectJson(projectRootDir)).componentPath));
}

function need(op, key) {
  const v = op[key];
  if (v === undefined || v === null || v === "") {
    throw new Error(`${op.op}: '${key}' is required`);
  }
  return v;
}

//WHEEL strips unsupported properties during validation. Check the saved
//task before warning, and return field names only, never supplied values.
async function completionWarning(root, id, props) {
  const requested = ["manualFinishCondition", "condition"].filter((key)=>{
    return Object.hasOwn(props ?? {}, key);
  });
  if (!requested.length)
    return {};
  const saved = await readComponentJsonByID(root, id);
  if (saved.type !== "task")
    return {};
  const ignored = requested.filter((key)=>{
    return !Object.hasOwn(saved, key);
  });
  if (!ignored.length)
    return {};
  return { warning: {
    code: "unsupported_task_completion",
    ignored,
    hint: "These fields were not saved. For a task, use the script exit code or set checker to a result-checking script filename."
  } };
}

const REQUIRED = {
  add_component: ["type"],
  update_component: ["id"],
  move_component: ["id", "pos"],
  remove_component: ["id"],
  add_link: ["src", "dst"],
  remove_link: ["src", "dst"],
  add_file_link: ["src", "dst", "src_file", "dst_file"],
  remove_file_link: ["src", "dst", "src_file", "dst_file"],
  add_input_file: ["id", "name"],
  add_output_file: ["id", "name"],
  remove_input_file: ["id", "name"],
  remove_output_file: ["id", "name"],
  write_file: ["id", "filename"]
};
const OPTIONAL = {
  add_component: ["ref", "parent_id", "name", "pos", "props"],
  update_component: ["name", "props"],
  add_link: ["is_else"],
  remove_link: ["is_else"],
  write_file: ["content"]
};

/**A field of another operation would be left out without a word. */
function assertUsed(op) {
  const used = ["op", ...REQUIRED[op.op], ...OPTIONAL[op.op] ?? []];
  const unused = Object.keys(op).filter((key)=>{
    return !used.includes(key) && ![undefined, null, "", false].includes(op[key]);
  });
  if (unused.length > 0)
    throw Object.assign(new Error(`${op.op} does not use '${unused.join("', '")}'; it takes ${used.slice(1).join(", ")}`), { code: "UNUSED_FIELD" });
  if (op.op === "write_file" && typeof op.content !== "string")
    throw new Error("write_file: 'content' is required ('' makes the file empty)");
}

/**
 * Refuse a batch that cannot succeed before the first file is written: a missing parameter, or a
 * component that is not in the project and not made earlier in the batch.
 */
async function checkOperations(projectRootDir, operations) {
  const known = await componentIDs(projectRootDir);
  const refs = {};
  for (const [i, op] of operations.entries()) {
    try {
      assertUsed(op);

      for (const key of REQUIRED[op.op])
        need(op, key);
      [op.id, op.parent_id, op.src, op.dst].forEach(makeResolver(refs, known));
      if (op.op === "add_component" && op.ref) {
        refs[op.ref] = `$${op.ref}`;
        known.add(refs[op.ref]);
      }
    } catch (e) {
      e.rolledBack = true;
      e.message = `operation #${i} (${op.op}) failed: ${e.message} -- whole batch rolled back, nothing was applied`;
      throw e;
    }
  }
}

/**
 * Write what a person has saved in WHEEL's text editor. WHEEL waits 10 s before it does so; written in
 * the middle of a batch, the save would be confirmed and then lost in a rollback, or land in a folder
 * that has been renamed. New saves wait in the project's queue until the batch is over.
 */
async function flushEditor(projectRootDir, dirs, operations) {
  const targets = operations.filter((op)=>{
    return op.op === "write_file" && op.filename && dirs.has(op.id);
  }).map((op)=>{
    return path.resolve(dirs.get(op.id), op.filename);
  });
  const look = ()=>{
    return Promise.all(targets.map((file)=>{
      return fs.stat(file, { bigint: true }).catch(()=>{
        return null;
      });
    }));
  };
  const before = await look();
  await flushPendingSaves(projectRootDir);
  const after = await look();
  const saved = targets.filter((file, i)=>{
    return after[i]?.ctimeNs !== before[i]?.ctimeNs;
  }).map((file)=>{
    return `'${path.relative(projectRootDir, file)}'`;
  });
  if (saved.length > 0) {
    throw Object.assign(new Error(`A person has just saved ${[...new Set(saved)].join(", ")} in WHEEL's editor. Nothing was changed. `
      + "Read it again with component_read_file before you write it."), { code: "FILE_CHANGED" });
  }
}

/**Copies of all that WHEEL can write in any operation. What only one operation touches is added by it. */
async function beginUndo(projectRootDir) {
  const [gitDir, index] = (await gitPromise(projectRootDir, ["rev-parse", "--absolute-git-dir", "--git-path", "index"], projectRootDir))
    .trim()
    .split("\n");
  const files = [path.join(projectRootDir, projectJsonFilename)];
  for (const rel of Object.values((await getProjectJson(projectRootDir)).componentPath)) {
    const file = path.resolve(projectRootDir, rel, componentJsonFilename);
    if (await fs.pathExists(file))
      files.push(file);
  }
  try {
    return await new FileUndo(projectRootDir, gitDir, path.resolve(projectRootDir, index)).begin(files);
  } catch (err) {
    throw Object.assign(new Error(`Nothing was changed: the files could not be copied before the edit (${err.code ?? err.message}). `
      + "Ask the user to check the free space and the permissions of the project folder."), { code: "NOT_PREPARED" });
  }
}

/**
 * update a component's properties, as WHEEL's GUI handler onUpdateComponent does. A rename needs no
 * flush of the text editor here: flushEditor has written the pending saves before the batch
 */
async function mergeAndUpdate(projectRootDir, id, op, undo) {
  const current = await readComponentJsonByID(projectRootDir, id);
  const merged = { ...current, ...(op.props || {}) };
  if (merged.ID !== current.ID || merged.parent !== current.parent) {
    throw new Error("Component identity and parent cannot be changed through props");
  }
  if (op.name) {
    merged.name = op.name;
  }
  if (merged.name !== current.name)
    assertName(merged.name);
  const componentDir = await getComponentDir(projectRootDir, id, true);
  await assertProperties(projectRootDir, componentDir, current, op.props);
  if (typeof merged.name === "string" && path.basename(componentDir) !== merged.name)
    undo.willMove(componentDir, path.join(path.dirname(componentDir), merged.name));
  await updateComponent(projectRootDir, id, merged);
  return current;
}

/**WHEEL's own removal says nothing when there is no such link, and may take away half of another one. */
async function assertLinked(projectRootDir, src, dst, isElse) {
  const from = await readComponentJsonByID(projectRootDir, src);
  const [asked, other] = isElse ? [from.else, from.next] : [from.next, from.else];
  if (asked?.includes(dst))
    return;
  const hint = other?.includes(dst) ? `. There is one on the ${isElse ? "main" : "else"} branch: set is_else to ${!isElse}` : "";
  throw Object.assign(new Error(`There is no such link${hint}`), { code: "NO_SUCH_LINK" });
}

/**An if can lead to the same component on both branches. WHEEL takes away the way back with the first of them. */
async function keepOtherBranch(projectRootDir, src, dst) {
  const from = await readComponentJsonByID(projectRootDir, src);
  if (!from.next?.includes(dst) && !from.else?.includes(dst))
    return;
  const to = await readComponentJsonByID(projectRootDir, dst);
  if (!to.previous.includes(src))
    await writeComponentJsonByID(projectRootDir, dst, { ...to, previous: [...to.previous, src] });
}

async function isFileLinked(projectRootDir, src, srcFile, dst, dstFile) {
  const from = await readComponentJsonByID(projectRootDir, src);
  const named = (files)=>{
    return files?.find((file)=>{
      return file.name === srcFile;
    });
  };
  //an outer component hands its input files on to its children
  const targets = [...named(from.outputFiles)?.dst ?? [], ...named(from.inputFiles)?.forwardTo ?? []];
  return targets.some((target)=>{
    return target.dstNode === dst && target.dstName === dstFile;
  });
}

async function writeComponentFile(projectRootDir, id, filename, content, undo) {
  const target = await fileToWrite(projectRootDir, await getComponentDir(projectRootDir, id, true), filename);
  await undo.keep(target);
  await writeInPlace(target, content || "");
  await undo.written(target);
  await gitAdd(projectRootDir, target);
  return path.relative(projectRootDir, target);
}

/**
 * workflow level whose view draws the link between src and dst: their common parent, or for a
 * file link between a component and its own child, the outer component (WHEEL's isParent cases)
 * @returns {Promise<string>} component ID of that level
 */
async function linkLevel(projectRootDir, src, dst) {
  const [s, d] = await Promise.all([readComponentJsonByID(projectRootDir, src), readComponentJsonByID(projectRootDir, dst)]);
  return d.parent === src ? src : s.parent;
}

async function applyOperation(projectRootDir, op, refs, touchedParents, undo) {
  await undo.nextStep();
  const R = makeResolver(refs, await componentIDs(projectRootDir));
  switch (op.op) {
    case "add_component": {
      const parentID = R(op.parent_id) || await rootComponentID(projectRootDir);
      if (op.type === "stepjobTask" && (await readComponentJsonByID(projectRootDir, parentID)).type !== "stepjob") {
        throw new Error("stepjobTask requires a stepjob parent");
      }
      const parentDir = await getComponentDir(projectRootDir, parentID, true);
      await undo.willCreate(parentDir, getComponentDefaultName(need(op, "type")), [componentJsonFilename, defaultPSconfigFilename]);
      const c = await createNewComponent(projectRootDir, parentDir, op.type, op.pos || { x: 100, y: 100 });
      await undo.look(true); //before the new folder gets its name
      if (op.name || op.props) {
        await mergeAndUpdate(projectRootDir, c.ID, op, undo);
      }
      if (op.ref) {
        refs[op.ref] = c.ID;
      }
      touchedParents.add(parentID);
      return { op: op.op, ID: c.ID, ref: op.ref, ...await completionWarning(projectRootDir, c.ID, op.props) };
    }
    case "move_component": {
      const id = R(need(op, "id"));
      const current = await readComponentJsonByID(projectRootDir, id);
      if (id === await rootComponentID(projectRootDir))
        throw new Error("Cannot move the workflow root");
      await updateComponentPos(projectRootDir, id, need(op, "pos"));
      touchedParents.add(current.parent);
      return { op: op.op, ID: id };
    }
    case "update_component": {
      const id = R(need(op, "id"));
      const before = await mergeAndUpdate(projectRootDir, id, op, undo);
      touchedParents.add(before.parent);
      return { op: op.op, ID: id, ...await completionWarning(projectRootDir, id, op.props) };
    }
    case "remove_component": {
      const id = R(need(op, "id"));
      if (id === await rootComponentID(projectRootDir))
        throw new Error("Cannot remove the workflow root");
      const current = await readComponentJsonByID(projectRootDir, id);
      await removeComponent(projectRootDir, id);
      touchedParents.add(current.parent);
      return { op: op.op, ID: id };
    }
    case "add_link": {
      const [src, dst] = [R(need(op, "src")), R(need(op, "dst"))];
      const from = await readComponentJsonByID(projectRootDir, src);
      if (op.is_else && from.type !== "if")
        throw new Error("is_else: only an if component has an else branch");
      //asked again for an else link, WHEEL adds one on the main branch
      if ((op.is_else ? from.else : from.next)?.includes(dst))
        return { op: op.op, note: "This link was already there" };
      await addLink(projectRootDir, src, dst, Boolean(op.is_else));
      touchedParents.add(await linkLevel(projectRootDir, src, dst));
      return { op: op.op };
    }
    case "remove_link": {
      const [src, dst] = [R(need(op, "src")), R(need(op, "dst"))];
      await assertLinked(projectRootDir, src, dst, Boolean(op.is_else));
      await removeLink(projectRootDir, src, dst, Boolean(op.is_else));
      await keepOtherBranch(projectRootDir, src, dst);
      touchedParents.add(await linkLevel(projectRootDir, src, dst));
      return { op: op.op };
    }
    case "add_file_link": {
      const [src, dst] = [R(need(op, "src")), R(need(op, "dst"))];
      [need(op, "src_file"), need(op, "dst_file")].forEach(assertFileName);
      //WHEEL would write the same link a second time
      if (await isFileLinked(projectRootDir, src, op.src_file, dst, hasMagic(op.dst_file) ? "./" : op.dst_file))
        return { op: op.op, note: "This file link was already there" };
      await addFileLink(projectRootDir, src, op.src_file, dst, op.dst_file);
      touchedParents.add(await linkLevel(projectRootDir, src, dst));
      return { op: op.op, ...hasMagic(op.dst_file) ? { note: `dst_file was saved as './': the files keep their names. '${op.dst_file}' is a pattern` } : {} };
    }
    case "remove_file_link": {
      const [src, dst] = [R(need(op, "src")), R(need(op, "dst"))];
      if (!await isFileLinked(projectRootDir, src, need(op, "src_file"), dst, need(op, "dst_file")))
        throw Object.assign(new Error(`There is no such file link from '${op.src_file}' to '${op.dst_file}'`), { code: "NO_SUCH_LINK" });
      await removeFileLink(projectRootDir, src, op.src_file, dst, op.dst_file);
      touchedParents.add(await linkLevel(projectRootDir, src, dst));
      return { op: op.op };
    }
    case "add_input_file": {
      const id = R(need(op, "id"));
      assertFileName(need(op, "name"));
      const current = await readComponentJsonByID(projectRootDir, id);
      //Naming the same file twice asks for nothing new; it must not undo a whole batch.
      if (current.inputFiles?.some((entry)=>{
        return entry.name === op.name;
      }))
        return { op: op.op, note: `${op.name} was already there` };
      await addInputFile(projectRootDir, id, op.name);
      touchedParents.add(current.parent);
      return { op: op.op };
    }
    case "add_output_file": {
      const id = R(need(op, "id"));
      assertFileName(need(op, "name"));
      const current = await readComponentJsonByID(projectRootDir, id);
      //Naming the same file twice asks for nothing new; it must not undo a whole batch.
      if (current.outputFiles?.some((entry)=>{
        return entry.name === op.name;
      }))
        return { op: op.op, note: `${op.name} was already there` };
      await addOutputFile(projectRootDir, id, op.name);
      touchedParents.add(current.parent);
      return { op: op.op };
    }
    case "remove_input_file":
    case "remove_output_file": {
      //Delete a workflow declaration, never the file on disk. WHEEL unlinks its peers.
      const id = R(need(op, "id"));
      const name = need(op, "name");
      const current = await readComponentJsonByID(projectRootDir, id);
      const input = op.op === "remove_input_file";
      const files = input ? current.inputFiles : current.outputFiles;
      const file = files?.find((entry)=>{
        return entry.name === name;
      });
      if (!file)
        throw Error("Unknown file declaration");
      //Core removal visits src/dst only. Parent declarations also point inward.
      const children = (input ? file.forwardTo : file.origin) ?? [];
      for (const child of children) {
        if (input)
          await removeFileLink(projectRootDir, id, name, R(child.dstNode), child.dstName);
        else await removeFileLink(projectRootDir, R(child.srcNode), child.srcName, id, name);
      }
      if (children.length)
        touchedParents.add(id);
      const remove = input ? removeInputFile : removeOutputFile;
      await remove(projectRootDir, id, name);
      touchedParents.add(current.parent);
      return { op: op.op, ID: id, name };
    }
    case "write_file":
      return { op: op.op, file: await writeComponentFile(projectRootDir, R(need(op, "id")), need(op, "filename"), op.content, undo) };
    default:
      throw new Error(`unsupported op ${op.op}`);
  }
}

export const MAX_STEP_NOTIFY_MS = 2000;

//reasons that an agent can act on; any other failure of a batch is BATCH_ROLLED_BACK
const KEPT_CODES = ["NO_SUCH_COMPONENT", "OUTSIDE_PROJECT", "RESERVED_FILE", "INVALID_FILENAME", "IS_LINK", "NOT_A_FILE", "FILE_CHANGED", "INVALID_CONDITION", "STORAGE_NOT_ALLOWED", "NOT_A_PROPERTY", "INVALID_NAME", "UNUSED_FIELD", "NO_SUCH_LINK"];

/**notify every touched workflow level, or the root level when nothing was touched */
async function notifyLevels(projectRootDir, levels) {
  for (const parentID of levels.size ? levels : [null]) {
    await notifyGui(projectRootDir, parentID);
  }
}

/**
 * apply operations atomically inside the project's edit queue
 * @param {string} projectRootDir - project root
 * @param {Array<object>} operations - validated operations
 * @param {number|undefined} baseRevision - revision the agent last saw
 * @param {string} actor - "mcp:agent-<label>"
 * @param {object} [options] - internal GUI precondition, optional connection-bound lease, stepwise display
 *   and waiting for a person who is editing one of the components
 * @param {number} [options.stepNotifyMs] - >0: show each operation on the GUI and pause this long
 *   before the next one (capped at MAX_STEP_NOTIFY_MS); 0: the GUI sees only the final state
 * @param {number} [options.waitMs] - >0: while a person is editing (editHold.js), try again until this time is over
 * @param {AbortSignal} [options.signal] - ends the waiting, never an edit that has been sent
 * @returns {Promise<object>} { revision, results, refs }
 */
export async function applyBatch(projectRootDir, operations, baseRevision, actor, { waitMs = 0, signal, ...options } = {}) {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const left = deadline - performance.now();
    const outcome = await applyOnce(projectRootDir, operations, baseRevision, actor, { ...options, mayWait: left > 0 });
    if (!outcome.held)
      return outcome;
    //look again every second: a hold can end just before the waiting starts
    await nextHoldEnd(Math.min(left, 1000), signal);
    signal?.throwIfAborted();
  }
}

async function applyOnce(projectRootDir, operations, baseRevision, actor, { check, stepNotifyMs = 0, mayWait }) {
  const agent = actor.startsWith("mcp:");
  const refs = {};
  const touched = new Set();
  const guard = guardQueuedEdit(projectRootDir, baseRevision);
  const opNames = operations.map((o)=>{
    return o.op;
  });
  const stepMs = Math.min(Math.max(0, Math.trunc(stepNotifyMs) || 0), MAX_STEP_NOTIFY_MS);
  let stepLevels = new Set();
  const written = [];
  let undo;
  try {
    const { results, after } = await runAsActor(actor, ()=>{
      return applyAtomic({
        serialize: (fn)=>{ return enqueueProjectOperation(projectRootDir, fn); },
        before: async ()=>{
          const project = guard();
          await assertEditable(projectRootDir);
          if (check)
            await check(project);
          if (agent) {
            await assertNotHeld(projectRootDir, project, operations);
            if (baseRevision === undefined)
              await assertUnchangedSinceRefusal(actor, projectRootDir, operations);
          }
          const dirs = agent ? await componentDirs(projectRootDir) : new Map();
          //a stepwise batch shows the person how far it gets, so it is not refused beforehand
          if (stepMs === 0)
            await checkOperations(projectRootDir, operations);
          await flushEditor(projectRootDir, dirs, operations);
        },
        snapshot: async ()=>{ undo = await beginUndo(projectRootDir); },
        restore: async ()=>{
          await writesSettled(projectRootDir);
          return undo.undo();
        },
        operations,
        apply: async (op)=>{
          stepLevels = new Set();
          const result = await applyOperation(projectRootDir, op, refs, stepLevels, undo);
          written.push(result);
          await undo.endStep();
          stepLevels.forEach((id)=>{
            touched.add(id);
          });
          return result;
        },
        //stepwise display; the queue slot stays held, so a GUI edit still cannot interleave.
        //after a rollback the GUI may have shown some steps: show it the restored levels
        ...stepwiseHooks({
          stepMs,
          count: operations.length,
          notify: (phase, i)=>{
            if (phase === "step") {
              announceActivity(projectRootDir, actor, opNames[i], { step: i + 1, count: operations.length });
            }
            return notifyLevels(projectRootDir, phase === "step" ? stepLevels : touched);
          }
        }),
        after: async ()=>{
          await undo.discard();
          const revision = bumpRevision(projectRootDir, operations.length > 1 ? "apply_batch" : opNames[0], { n: operations.length, ops: opNames });
          await notifyLevels(projectRootDir, touched);
          await tellScreensOfFiles(projectRootDir, written);
          return revision;
        }
      });
    });
    return { revision: after, results, refs };
  } catch (e) {
    if (e.hold) {
      //without a base revision the next try must still notice what the person saved
      if (baseRevision === undefined)
        rememberRefusal(actor, projectRootDir, e);
      if (mayWait)
        return { held: true };
    }
    if (e.rolledBack && undo)
      e.filesLeft = [...undo.left];
    if (e.rolledBack && !KEPT_CODES.includes(e.code))
      e.code = "BATCH_ROLLED_BACK";
    if (e.code === "UNDO_INCOMPLETE")
      bumpRevision(projectRootDir, "undo_incomplete", { n: operations.length, ops: opNames });
    publishRejection(projectRootDir, e, { actor, operations: opNames, revision: getRevision(projectRootDir) });
    throw e;
  }
}
