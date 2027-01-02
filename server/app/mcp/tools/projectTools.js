/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { assertEditable } from "../editable.js";
import { clearComponentLogs } from "../collab_core/componentLog.js";

/*
 * Tools to create, edit and delete projects and to edit workflows.
 */
import path from "node:path";
import fs from "fs-extra";
import { z } from "zod/v4";
import { projectList, rootDir, projectJsonFilename } from "../../db/db.js";
import { readJsonGreedy } from "../../core/fileUtils.js";
import { addProject, renameProject } from "../../core/projectOperations.js";
import { getProjectJson, updateProjectDescription } from "../../core/projectJsonFileOperator.js";
import { getComponentTree } from "../../core/componentOperations.js";
import { readComponentJson } from "../../core/componentJsonIO.js";
import { removeTempd } from "../../core/tempd.js";
import { enqueueProjectOperation } from "../../handlers/workflowEditor.js";
import { projectOperationQueues } from "../../handlers/projectController.js";
import { onGetProjectList } from "../../handlers/projectList.js";
import { flushPendingSaves } from "../../handlers/rapid.js";
import { sendProjectJson } from "../../handlers/senders.js";
import { getSio } from "../../core/global.js";
import { runAsActor, getRevision, bumpRevision, guardQueuedEdit, forgetRevision, changesSince } from "../revision.js";
import { wrap, resolveProject, rootComponentID, ProjectRef as P } from "./common.js";
import { COMPONENT_TYPES, OperationSchema, applyBatch, MAX_STEP_NOTIFY_MS } from "./workflowOps.js";
import { publishRejection } from "../changeNotice.js";
import { assertProjectNotHeld, MAX_WAIT_S } from "../editHold.js";
import { componentDir, componentDirs } from "../places.js";
import { storageRule } from "../properties.js";
import { assertNoRun, assertToldOfChanges, flushEditorSaves } from "../personWork.js";
import { pauseWithin } from "../collab_core/revisionLog.js";
import { STUDY_GUIDE, STUDY_POINTER } from "../studySettings.js";

//The step by step display of one batch keeps everybody else waiting.
const MAX_DISPLAY_MS = 30000;

/**The list on every open home screen, with name, description, times and state as WHEEL itself sends it. */
async function showProjectList() {
  await onGetProjectList(null, (list)=>{
    getSio()?.emit("projectList", list);
  }).catch(()=>{}); //only the display
}

/**Edit and wait for a person as long as asked, but not longer than MAX_WAIT_S; the answer says so. */
async function editWaiting(project, operations, baseRevision, actor, seconds = 0, options = {}) {
  const note = seconds > MAX_WAIT_S && { wait_note: `wait_for_person_s is at most ${MAX_WAIT_S}: this call used ${MAX_WAIT_S} instead of ${seconds}. Call again to wait longer.` };
  try {
    return { ...await applyBatch(project, operations, baseRevision, actor, { ...options, waitMs: Math.min(seconds, MAX_WAIT_S) * 1000 }), ...note };
  } catch (err) {
    if (note && err.hold)
      Object.assign(err.hold, note);
    throw err;
  }
}

/**
 * Refuse an operation on the whole project while a run is active or about to be. Requests that wait
 * in WHEEL's operation queue count, too: a run would start in a folder that is gone. The start of a
 * run waits for the edit queue, in which this is called, so it cannot get in between.
 */
async function assertIdle(root) {
  const requests = projectOperationQueues.get(root);
  if (requests && requests.size() + requests.getRunning().length > 0) {
    throw Object.assign(new Error("The project is just being started, stopped, saved or reset. Nothing was changed. Check project_status and try again."), { code: "RUN_IN_PROGRESS" });
  }
  await assertNoRun(root);
}

/**true when the operations delete a component or replace a file that is there now */
async function replacesWork(root, operations) {
  const { componentPath } = await getProjectJson(root);
  return operations.some(({ op, id, filename })=>{
    return Object.hasOwn(componentPath, id ?? "") && (op === "remove_component"
      || (op === "write_file" && typeof filename === "string" && fs.existsSync(path.resolve(root, componentPath[id], filename))));
  });
}

/**compact, agent-friendly view of one component */
function summarize(c) {
  const s = { ID: c.ID, name: c.name, type: c.type, description: c.description || undefined, disable: c.disable || undefined, state: c.state };
  for (const k of ["pos", "script", "host", "useJobScheduler", "queue", "submitOption", "include", "condition", "start", "end", "step", "indexList"]) {
    if (c[k] !== undefined && c[k] !== null && !(Array.isArray(c[k]) && c[k].length === 0)) {
      s[k] = c[k];
    }
  }
  if (["task", "stepjobTask", "bulkjobTask"].includes(c.type)) {
    //Report configuration without copying checker paths or retry expressions.
    s.hasChecker = Boolean(c.checker);
    s.hasRetryCondition = c.retryCondition != null;
    if (Number.isFinite(c.retry))
      s.retry = c.retry;
    if (c.type === "bulkjobTask")
      s.manualFinishCondition = Boolean(c.manualFinishCondition);
  }
  s.next = c.next;
  s.else = c.else && c.else.length ? c.else : undefined;
  s.inputFiles = (c.inputFiles || []).map((f)=>{
    return { name: f.name, src: f.src };
  });
  s.outputFiles = (c.outputFiles || []).map((f)=>{
    return { name: f.name, dst: f.dst };
  });
  return s;
}

async function readWorkflowView(projectRootDir, componentID) {
  const id = componentID || await rootComponentID(projectRootDir);
  const dir = await componentDir(projectRootDir, id);
  const self = await readComponentJson(dir);
  const pj = await getProjectJson(projectRootDir);
  const children = [];
  for (const [cid, rel] of Object.entries(pj.componentPath)) {
    if (cid !== id && path.dirname(path.resolve(projectRootDir, rel)) === dir) {
      children.push(summarize(await readComponentJson(path.resolve(projectRootDir, rel))));
    }
  }
  return { project: pj.name, projectState: pj.state, revision: getRevision(projectRootDir), component: summarize(self), children };
}

export function registerProjectTools(server, actor, lastTold = ()=>{}) {
  /**editWaiting, but what a person changed is not deleted or replaced before this agent knows of it */
  const edit = (root, operations, baseRevision, seconds, options)=>{
    const told = lastTold(root);
    return editWaiting(root, operations, baseRevision, actor(), seconds, { ...options, check: async ()=>{
      if (!await replacesWork(root, operations))
        return;
      await flushPendingSaves(root);
      assertToldOfChanges(root, told, baseRevision);
    } });
  };
  const mode = process.env.WHEEL_MCP_REQUIRE_REVISION ?? "0";
  if (!["0", "1"].includes(mode))
    throw new Error("WHEEL_MCP_REQUIRE_REVISION must be 0 or 1");
  const revision = z.number().int();
  const baseRevision = (mode === "1" ? revision.nonnegative() : revision.optional())
    .describe("Revision read before editing. On conflict, read again and compare changes before retrying.");
  const waitForPerson = z.number().int()
    .min(0)
    .optional()
    .describe(`How many seconds this call may wait (default 0; at most ${MAX_WAIT_S}, a larger number counts as ${MAX_WAIT_S}) while a person is editing one of the components on screen. If it is still being edited, the answer is EDIT_IN_PROGRESS and nothing has changed.`);
  server.registerTool("project_list", { description: "List WHEEL projects (id, name, path, state, description, revision).", inputSchema: {} }, wrap(async ()=>{
    const rows = [];
    for (const e of projectList.getAll()) {
      try {
        const pj = await readJsonGreedy(path.join(e.path, projectJsonFilename));
        rows.push({ id: e.id, name: pj.name, path: e.path, state: pj.state, description: pj.description, revision: getRevision(e.path) });
      } catch {
        /*stale entry */
      }
    }
    return { projects: rows };
  }));

  server.registerTool("project_create", {
    description: "Create a new WHEEL project under the server's project root directory.",
    inputSchema: { name: z.string().regex(/^[\w-]+$/), description: z.string().optional() }
  }, wrap(async ({ name, description })=>{
    await addProject(path.join(rootDir, name), description || "created by AI agent via MCP");
    const entry = projectList.getAll().find((e)=>{
      return path.basename(e.path) === `${name}.wheel`;
    });
    await showProjectList();
    return { id: entry.id, path: entry.path, revision: getRevision(entry.path) };
  }));

  server.registerTool("project_get", { description: "Get project metadata, revision, and component tree.", inputSchema: { project: P } }, wrap(async ({ project })=>{
    const root = resolveProject(project);
    const pj = await getProjectJson(root);
    await componentDirs(root);
    return { name: pj.name, description: pj.description, state: pj.state, readOnly: Boolean(pj.readOnly), revision: getRevision(root), tree: await getComponentTree(root, root) };
  }));

  server.registerTool("project_update", {
    description: "Update a project's description and/or rename it.",
    inputSchema: { project: P, description: z.string().optional(), new_name: z.string().regex(/^[\w-]+$/)
      .optional(), base_revision: baseRevision }
  }, wrap(async ({ project, description, new_name, base_revision })=>{
    if (!new_name && typeof description !== "string")
      throw new Error("Nothing to change: give description, new_name or both");
    const root = resolveProject(project);
    const guard = guardQueuedEdit(root, base_revision);
    return runAsActor(actor(), ()=>{
      return enqueueProjectOperation(root, async ()=>{
        const id = guard();
        await assertEditable(root);
        if (new_name) {
          await assertIdle(root);
          await assertProjectNotHeld(root);
          //the text editor's waiting saves know the old folder only
          await flushEditorSaves(root);
        }
        //first the step that can be refused: a refused update must leave nothing behind
        let newRoot = root;
        if (new_name) {
          await renameProject(id, new_name, root);
          newRoot = projectList.get(id).path;
        }
        if (typeof description === "string") {
          await updateProjectDescription(newRoot, description);
        }
        const revision = bumpRevision(newRoot, "project_update", { description: typeof description === "string", new_name });
        await sendProjectJson(newRoot).catch(()=>{});
        await showProjectList();
        return { path: newRoot, revision };
      });
    }).catch((e)=>{
      publishRejection(root, e, { actor: actor(), operations: ["project_update"], revision: getRevision(root) });
      throw e;
    });
  }));

  server.registerTool("project_delete", {
    description: "Delete a project directory and remove it from the list. Requires confirm_name equal to the project name. "
      + "Refused while a run is being prepared, started, running or stopped (RUN_IN_PROGRESS), and for a read-only project (NOT_EDITABLE): a stopped or failed run leaves the project read-only until project_clean. "
      + "Also refused when a person changed the project and you have not read the changes yet (REVISION_CONFLICT): tell your user before you delete it all the same.",
    inputSchema: { project: P, confirm_name: z.string(), base_revision: revision.optional()
      .describe("Revision you have read. Set it to refuse the deletion when anybody changed the project since.") }
  }, wrap(async ({ project, confirm_name, base_revision })=>{
    const root = resolveProject(project);
    const guard = guardQueuedEdit(root, base_revision);
    const told = lastTold(root);
    return enqueueProjectOperation(root, async ()=>{
      const id = guard();
      const { name } = await getProjectJson(root);
      if (confirm_name !== name) {
        throw new Error(`confirm_name must be '${name}'`);
      }
      await assertIdle(root);
      //read again: WHEEL unlocks a finished project at the very end of its run
      const pj = await getProjectJson(root);
      if (pj.readOnly || pj.state === "preparing") {
        throw Object.assign(new Error(`The project is ${pj.readOnly ? "read-only" : "locked"} (state=${pj.state}). Nothing was deleted. After a stopped or failed run, project_clean ends this. Otherwise a person locked it: ask your user, who can delete it on WHEEL's Home screen.`), { code: "NOT_EDITABLE" });
      }
      await assertProjectNotHeld(root);
      await flushEditorSaves(root);
      assertToldOfChanges(root, told, base_revision);
      await Promise.all([removeTempd(root, "viewer"), removeTempd(root, "download"), fs.remove(root)]);
      await projectList.remove(id);
      clearComponentLogs(root);
      forgetRevision(id);
      await showProjectList();
      return { deleted: root };
    });
  }));

  server.registerTool("workflow_component_types", { description: "List component types and the main properties an agent can set.", inputSchema: {} }, wrap(async ()=>{
    return {
      types: COMPONENT_TYPES,
      stepjobTask: { parent_id: "ID of the enclosing stepjob component. Use add_link between its child tasks to establish step order." },
      task: {
        script: "entry-point filename in the component dir (create it with write_file)",
        checker: "Result-checking script filename. Without a checker the script exit code determines success. Ordinary tasks ignore manualFinishCondition and condition.",
        host: "'localhost' or a remotehost name (remote task, e.g. Fugaku)",
        useJobScheduler: "submit as batch job on the remote host",
        queue: "queue name",
        submitOption: "extra submit options. WHEEL rejects any text that contains the scheduler's queue option, even inside a word: for Slurm (-p) write -c 1, not --cpus-per-task=1",
        include: "remote task: array of result files to copy back when it finishes, e.g. ['result.txt']. Other files, including a batch job's standard output, stay on the remote host and cannot be read here"
      },
      PS: STUDY_GUIDE,
      condition: "if, while, break, continue: the filename of a script in the component (exit code 0 means true), or a simple expression such as WHEEL_CURRENT_INDEX < 10, with numbers, strings, names of environment variables, comparisons, arithmetic, && || ! and brackets. retryCondition of a task: the same.",
      storage: { storagePath: `Absolute path. On this machine ${storageRule("<project id>")}. For any other place the user sets it on the screen.` },
      cases: "PS, for, foreach and while run their children once per case, in one folder per case. That folder is next to the component, not inside it: the results of ps are in ps_n_10/, ps_n_20/, not in ps/. project_wait and project_status list the cases with their folder in the project and their values; component_read_file reads their results with case.",
      notes: "move_component takes id and pos {x,y} within the same parent. add_output_file/add_input_file + add_file_link pass files between components (add_output_file alone does not bring a remote file back); remove_input_file/remove_output_file take id and name, removing the declaration and its links while keeping disk files. add_link sets control-flow order (src runs before dst)."
    };
  }));

  server.registerTool("workflow_get", {
    description: "Read one workflow level (default: project root): the component and its direct children, plus the project revision to pass as base_revision. Tasks show hasChecker, hasRetryCondition and any explicit retry count. Bulk jobs also show manualFinishCondition.",
    inputSchema: { project: P, component_id: z.string().optional() }
  }, wrap(async ({ project, component_id })=>{
    return readWorkflowView(resolveProject(project), component_id);
  }));

  server.registerTool("workflow_edit", {
    description: "Apply ONE workflow edit. Pass base_revision from workflow_get to get conflict detection. EDIT_IN_PROGRESS means that a person is editing that component on screen: nothing was changed, try again later or set wait_for_person_s." + STUDY_POINTER,
    inputSchema: { project: P, base_revision: baseRevision, operation: OperationSchema, wait_for_person_s: waitForPerson }
  }, wrap(async ({ project, base_revision, operation, wait_for_person_s }, { signal })=>{
    return edit(resolveProject(project), [operation], base_revision, wait_for_person_s, { signal });
  }));

  server.registerTool("workflow_apply_batch", {
    description: "Apply several workflow edits atomically (all or nothing) in one serialized step. By default the GUI only sees the final state. "
      + `Set step_notify_ms (1-${MAX_STEP_NOTIFY_MS}) to let the user watch the assembly: the GUI is updated after every operation and the batch pauses that many ms before the next one. `
      + `GUI edits wait until the batch ends; on failure the whole batch is still rolled back and the GUI is shown the restored state. The call takes about step_notify_ms x (operations - 1) longer, but at most ${MAX_DISPLAY_MS / 1000} s: with many operations the pauses become shorter, because people on the screen have to wait for the end of the batch. `
      + "New components can be referenced later in the batch as '$<ref>'. EDIT_IN_PROGRESS means that a person is editing one of the components on screen: nothing was changed, try again later or set wait_for_person_s." + STUDY_POINTER,
    inputSchema: {
      project: P,
      base_revision: baseRevision,
      operations: z.array(OperationSchema).min(1)
        .max(200),
      step_notify_ms: z.number().int()
        .min(0)
        .max(MAX_STEP_NOTIFY_MS)
        .optional()
        .describe("0 (default): notify the GUI once at the end; >0: notify after each operation and pause this many ms"),
      wait_for_person_s: waitForPerson
    }
  }, wrap(async ({ project, base_revision, operations, step_notify_ms, wait_for_person_s }, { signal })=>{
    const stepNotifyMs = pauseWithin(MAX_DISPLAY_MS, step_notify_ms, operations.length);
    const answer = await edit(resolveProject(project), operations, base_revision, wait_for_person_s, { stepNotifyMs, signal });
    return stepNotifyMs < (step_notify_ms ?? 0) ? { ...answer, step_note: `The pauses were ${stepNotifyMs} ms instead of ${step_notify_ms} ms, so that the whole display takes at most ${MAX_DISPLAY_MS / 1000} s.` } : answer;
  }));

  server.registerTool("workflow_changes_since", {
    description: "Read-only. List the project's edits after base_revision, oldest first: revision, actor ('gui' = a human in the browser, 'mcp:<session>' = an agent), op, at (time) and detail. "
      + "Use it to see what the human changed in the GUI before editing again. truncated=true means some changes are no longer in the in-memory log (or the server restarted); re-read with workflow_get.",
    inputSchema: { project: P, base_revision: z.number().int()
      .min(0) }
  }, wrap(async ({ project, base_revision })=>{
    return changesSince(resolveProject(project), base_revision);
  }));
}
