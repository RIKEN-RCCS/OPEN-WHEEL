/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Nothing that a person changed is thrown away unnoticed.
 *
 *   resetProject         clean and revert. An agent's is refused while the project holds changes of
 *                        somebody else that are neither saved nor part of a run (PERSON_CHANGES),
 *                        unless it asks to keep them: then they are committed first (keepEdits.js).
 *   assertToldOfChanges  an agent's deletion or replacement is refused when a person changed the
 *                        project and this agent has not been told of it yet (REVISION_CONFLICT).
 *   assertNoRun          an agent's operation on the whole project is refused during a run.
 *   flushEditorSaves     the text editor keeps a save for some seconds before it writes the file.
 *                        Write it before the project is moved, copied, reset or deleted.
 *
 * What a person changed is read from two places. WHEEL stages every edit in git and commits at each
 * save and each start of a run, so the difference between the index and HEAD is what a reset would
 * discard. The change log says who made the changes since then; when it does not reach back that far
 * (WHEEL was restarted, or very many changes), they count as somebody else's.
 */
import fs from "node:fs";
import path from "node:path";
import { AsyncResource } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { flushPendingSaves } from "../handlers/rapid.js";
import { enqueueProjectOperation, startProjectEdits, stopProjectEdits } from "../handlers/workflowEditor.js";
import { changeAuthor } from "./changeNotice.js";
import { assertProjectNotHeld } from "./editHold.js";
import { preparations } from "./collab_core/waitForRun.js";
import { isStarting, isUnderWay } from "./editable.js";
import { commitEdits, isMoved, isOutside, onlyMoved, unsavedEdits } from "./keepEdits.js";
import { MCP_ROOM_PREFIX } from "./prompts.js";
import { assertRevision, bumpRevision, changesSince, changesSinceSaved, currentActor, getRevision, markSaved } from "./revision.js";
import { filesOfOthers } from "./runFiles.js";
import { isStopping } from "./stopWrites.js";

const isAgent = (clientID)=>{
  return typeof clientID === "string" && clientID.startsWith(MCP_ROOM_PREFIX);
};
const byPerson = (entry)=>{
  return entry.actor === "gui";
};

/**Call inside the edit queue. A save that cannot be written is reported to its own editor. */
export async function flushEditorSaves(root) {
  await flushPendingSaves(root);
}

/**Same for a request that does not run in the edit queue by itself. */
export function flushEditorSavesFirst(root) {
  return enqueueProjectOperation(root, ()=>{
    return flushEditorSaves(root);
  });
}

//----- what would be lost?
const SHOWN = 20;

const isMove = ({ op, detail })=>{
  return ["updateComponentPos", "move_component"].includes(op)
    || (Array.isArray(detail?.ops) && detail.ops.every((name)=>{ return name === "move_component"; }));
};

/**
 * What an agent's reset has to keep, or a refusal.
 * @param {string} root - project root
 * @param {string} actor - the session that asks: only its own edits are its to discard
 * @param {boolean} keepEdits - whether it asked to keep all edits
 * @param {{known: boolean, changed: Array}} outside - from filesOfOthers: saved files that were changed without WHEEL
 * @returns {Promise<{edits: Array, changes: Array, positionsOnly: boolean}|null>} null: nothing to keep
 */
async function editsToKeep(root, actor, keepEdits, outside) {
  const staged = await unsavedEdits(root);
  const names = outside.changed.map(({ file })=>{
    return file;
  });
  const edits = [...staged.filter(({ file })=>{
    return !names.includes(file);
  }), ...outside.changed.map((edit)=>{
    return { ...edit, outside_wheel: true };
  })];
  if (edits.length === 0)
    return null;
  const { known, changes } = changesSinceSaved(root);
  if (keepEdits)
    return { edits, changes, positionsOnly: false };
  const others = changes.filter((entry)=>{
    return entry.actor !== actor;
  });
  if (names.length === 0 && known && others.length === 0)
    return null;
  //where a box is on the screen has no effect on a run: keep it without asking
  if (names.length === 0 && (known ? others.every(isMove) : edits.every(onlyMoved)))
    return { edits, changes: others, positionsOnly: true };
  const who = others.some(byPerson) ? "A person changed this project on the WHEEL screen" : "Another agent changed this project";
  const files = outside.known
    ? "Saved files of this project were changed outside of WHEEL after its last run, and this would discard the changes."
    : "Saved files of this project are different now, and WHEEL does not know whether the last run or somebody changed them.";
  const listed = known
    ? `${who} after it was last saved or started, and this would discard the changes.`
    : "This project has unsaved changes, and WHEEL no longer knows who made them. They may be a person's.";
  const onlyFiles = names.length > 0 && (others.length === 0 || !known);
  const what = onlyFiles ? files : listed;
  throw Object.assign(new Error(`${what} Nothing was changed. To run again with these changes, call project_clean with keep_edits: true and then project_run: `
    + "the changes are saved first, and only the states and results of the last run are reset. Tell your user what was kept. "
    + "Only if your user wants to discard the changes that would_be_lost lists: a person presses the 'cleanup project' button on the WHEEL screen."), {
    code: "PERSON_CHANGES",
    lost: {
      would_be_lost: {
        count: others.length + names.length,
        incomplete: !known || others.length > SHOWN || edits.length > SHOWN,
        changes: others.slice(-SHOWN).map((entry)=>{
          const { revision, op, at, detail } = entry;
          return { revision, by: byPerson(entry) ? "person" : "another agent", op, at, ...detail && { detail } };
        }),
        files: edits.slice(0, SHOWN)
      }
    }
  });
}

/**Refuse a clean that would delete files of somebody. They are not in git, so keep_edits cannot keep them. */
function assertOnlyResults({ known, added }) {
  if (added.length === 0)
    return;
  const why = known
    ? "This project holds files that no run has made: somebody put them there or changed them, and a clean would delete them, also with keep_edits."
    : "This project holds files that are not saved, and WHEEL does not know whether a run has made them: it was last run before WHEEL kept a record, or WHEEL was stopped during the run. "
      + "A clean would delete them, also with keep_edits. This happens once: after the next run WHEEL knows.";
  throw Object.assign(new Error(`${why} Nothing was changed. Tell your user which files would_be_lost lists. `
    + "They can be moved out of the project, or a person can press the 'cleanup project' button on the WHEEL screen."), {
    code: "FILES_OF_OTHERS",
    lost: { would_be_lost: { count: added.length, files: added.slice(0, SHOWN) } }
  });
}

//project -> files that WHEEL's own question before an agent's clean is about: what is decided here is not asked again
const undecided = new Map();
export function unsavedForAgent(clientID, root) {
  return isAgent(clientID) ? undecided.get(root) : undefined;
}

/**What an agent has changed itself and did not ask to keep. */
async function ownEdits(root) {
  return (await unsavedEdits(root)).filter(({ fields })=>{
    return !fields;
  }).map(({ file, change })=>{
    return { status: change, name: file };
  });
}

/**Keep the edits as a commit, reset, and say what was kept. Without a reset the commit is taken back. */
async function resetKeeping(root, { edits, changes, positionsOnly }, reset) {
  const authors = [...new Set([...changes.map(changeAuthor), ...edits.some(isOutside) ? ["outside WHEEL"] : []])];
  const kept = await commitEdits(root, { edits, positionsOnly, author: authors.join(", ") || "unknown" });
  let done = false;
  try {
    done = await reset() === true;
  } finally {
    if (!done)
      await kept?.takeBack();
  }
  if (!done || !kept)
    return { done };
  const moved = edits.filter(isMoved).map((edit)=>{
    return { ...edit, fields: ["pos"] };
  });
  const files = positionsOnly ? moved : edits;
  return { done, kept: { commit: kept.commit, count: files.length, files: files.slice(0, SHOWN) } };
}

/**
 * Refuse to delete or replace something when a person changed the project and this agent has not
 * been told. The answer lists the changes, so the same call goes through when the agent repeats it.
 * Call inside the edit queue, after flushEditorSaves.
 * @param {string} root - project root
 * @param {number|undefined} told - revision up to which this agent has been told of changes
 * @param {number|undefined} baseRevision - revision that the agent named itself
 */
export function assertToldOfChanges(root, told, baseRevision) {
  if (baseRevision !== undefined) {
    assertRevision(root, baseRevision);
    return;
  }
  //an agent that asks about the project for the first time has not been told of anything
  const { changes, truncated } = changesSince(root, told ?? 0);
  if (!changes.some(byPerson) && !(truncated && told !== undefined))
    return;
  throw Object.assign(new Error("A person changed this project on the WHEEL screen, and you have not read the changes yet. "
    + "Nothing was changed. Look at changes and workflow_get, and repeat the call only if it does not undo what the person did."), {
    code: "REVISION_CONFLICT", currentRevision: getRevision(root), changes: changes.slice(-SHOWN)
  });
}

//----- runs
const TAIL_MS = 5000;

/**
 * Refuse an agent's operation on the whole project while a run is prepared, started, running or
 * being stopped. A run that has just ended still writes a few things: wait for that, not longer
 * than TAIL_MS. Call inside the edit queue: the next run cannot start while it is held.
 */
export async function assertNoRun(root) {
  const deadline = performance.now() + TAIL_MS;
  for (;;) {
    const { state } = await getProjectJson(root);
    //a leftover "preparing" has no run behind it, and a clean is the way out of it
    const running = ["running", "holding"].includes(state) || (state === "preparing" && isUnderWay(root));
    const active = isStarting(root) ? "starting" : running && state;
    if (!active && !isStopping(root) && !isUnderWay(root))
      return;
    if (active || performance.now() > deadline) {
      throw Object.assign(new Error(`A run of this project is ${active || (isStopping(root) ? "being stopped" : "not over yet")} (state=${state}). Nothing was changed. `
        + (["starting", "preparing"].includes(active)
          ? "It cannot be stopped before it is running. Wait with project_wait until it runs or its preparation has failed. If it waits for a file or a key, only a person can give it on the WHEEL screen."
          : "Wait for its end with project_wait, or stop it with project_stop, then try again.")), { code: "RUN_IN_PROGRESS" });
    }
    await delay(50);
  }
}

//----- clean and revert
const callers = new WeakMap(); //acknowledgement of a request -> who asked, and on what condition
/**The operation queue runs a request in the context of whoever woke it: keep the caller's. */
export function rememberCaller(ack) {
  if (typeof ack === "function")
    callers.set(ack, { ...callers.get(ack), actor: currentActor(), record: AsyncResource.bind(bumpRevision) });
}

/**
 * @param {Function} ack - acknowledgement of an agent's request
 * @param {Function} check - throws when the request must not be carried out any more
 * @param {{keepEdits?: boolean, kept?: object}} wish - kept is filled in with what was kept
 */
export function setPrecondition(ack, check, wish = {}) {
  callers.set(ack, { ...callers.get(ack), check, wish });
}

const resetting = new Set();

/**Edits that people send during an agent's reset wait for its end instead of being dropped. */
export function keepsWaitingEdits(root) {
  return resetting.has(root);
}

/**
 * A clean withdraws what waits in the operation queue. An agent's leaves the requests of people.
 * @returns {Function} puts them back into the queue
 */
export function setAside(clientID, queue) {
  const waiting = [];
  while (isAgent(clientID) && queue.size() > 0)
    waiting.push(queue.dequeue());
  const put = (rows)=>{
    for (const [job, id] of rows)
      queue.enqueue(job, false, id);
  };
  const own = (row)=>{
    return isAgent(row[0].args.clientID);
  };
  put(waiting.filter(own));
  return ()=>{
    return put(waiting.filter((row)=>{
      return !own(row);
    }));
  };
}

/**
 * Run WHEEL's clean or revert. Called from its operation queue.
 * @param {object} request - arguments of projectOperator
 * @param {Function} reset - async () => true when the project was reset, not when it was called off
 */
export async function resetProject({ clientID, projectRootDir: root, ack, operation }, reset) {
  const { record = bumpRevision, check, actor, wish = {} } = callers.get(ack) ?? {};
  if (!isAgent(clientID)) {
    await flushEditorSavesFirst(root);
    if (await reset() === true)
      markSaved(root, record(root, operation));
    return;
  }
  resetting.add(root);
  let decided = false;

  try {
    //no edit runs from here to the end, so what is checked is what is reset
    await stopProjectEdits(root);
    check?.();
    await assertNoRun(root);
    await assertProjectNotHeld(root);
    //the last run may have ended without them, and a clean deletes them, also one that keeps edits
    const others = await filesOfOthers(root);
    assertOnlyResults(others);
    const plan = await editsToKeep(root, actor, wish.keepEdits, others);
    const decidedReset = async ()=>{
      decided = true;
      undecided.set(root, wish.keepEdits ? [] : await ownEdits(root));
      return reset();
    };
    const { done, kept } = plan ? await resetKeeping(root, plan, decidedReset) : { done: await decidedReset() === true };
    if (done) {
      const deleted = others.all.filter((file)=>{
        return !fs.existsSync(path.join(root, file));
      });
      wish.deleted = { count: deleted.length, files: deleted.slice(0, SHOWN) };
    }
    if (done)
      markSaved(root, kept ? record(root, "cleanKeepingEdits", { files: kept.files.map(({ file })=>{ return file; }) }) : record(root, operation));
    wish.kept = kept;
  } finally {
    //refused: a run in preparation goes on, and its waits still get its outcome
    if (!decided)
      preparations.refused(ack);
    undecided.delete(root);
    resetting.delete(root);
    startProjectEdits(root);
  }
}
