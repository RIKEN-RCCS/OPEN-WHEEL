/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Tools for remote host settings (no secrets) and to run, control and watch projects.
 */
import { componentLog, conditionIssue } from "../collab_core/componentLog.js";
import { isStarting, isUnderWay } from "../editable.js";
import { isStopping } from "../stopWrites.js";
import { caseDir, listCases } from "../caseFolders.js";
import { componentDir, componentDirs, fileToRead, MAX_READ } from "../places.js";
import { explainRefusal } from "../studySettings.js";
import { access } from "../connectionAccess.js";
import { unfinishedBatches } from "../collab_core/fileUndo.js";
import { preparationReason } from "../preparationReason.js";
import { submitDetail } from "../collab_core/remoteAnswers.js";
import { assertProjectNotHeld } from "../editHold.js";
import { canCopyHost, guiHost, visibleHost, safeHostText } from "../publicHost.js";
import { propose } from "../hostReview.js";
import { hostProblem } from "../hostText.js";
import path from "node:path";
import fs from "fs-extra";
import { z } from "zod/v4";
import { remoteHost, componentJsonFilename, projectJsonFilename } from "../../db/db.js";
import { readJsonGreedy } from "../../core/fileUtils.js";
import { getProjectJson } from "../../core/projectJsonFileOperator.js";
import { getHosts } from "../../core/componentHostOperations.js";
import { onProjectOperation, projectOperationQueues } from "../../handlers/projectController.js";
import { validateHostSetting } from "../../handlers/remoteHost.js";
import { getSio } from "../../core/global.js";
import allowedOperations from "../../../../common/allowedOperations.js";
import { getRevision, guardQueuedEdit, runAsActor } from "../revision.js";
import { setPrecondition } from "../personWork.js";
import { wrap, resolveProject, projectID, ProjectRef as P } from "./common.js";
import { preparations, waitForRun } from "../collab_core/waitForRun.js";
import { rejectSecretKeys } from "../collab_core/revisionLog.js";
import { takeDeclinedPrompts } from "../prompts.js";

//no keyFile: with the MCP endpoint on, WHEEL refuses to connect to a host that has one
const HostSchema = z.object({
  name: z.string(),
  host: z.string(),
  port: z.number().int()
    .optional(),
  username: z.string(),
  jobScheduler: z.string().optional(),
  queue: z.array(z.string()).optional(),
  path: z.string().optional()
    .describe("remote working directory"),
  numJob: z.number().int()
    .optional()
}).strict();

const KEYS = " Keys, key file paths, passwords and passphrases are never accepted here: do not ask the user for them. The person prepares the login key outside this tool, with ssh-agent or on WHEEL's signer page.";

function noSecrets(obj) {
  //secrets never travel through the agent, and neither does the place of a key
  rejectSecretKeys(obj);

  for (const value of Object.values(obj).flat()) {
    if (typeof value === "string" && !safeHostText(value)) {
      throw new Error("Invalid host setting text");
    }
  }
}

//Say what to correct: WHEEL's own validation only says no.
function checkText(host) {
  const problem = hostProblem(host);
  if (problem)
    throw Object.assign(new Error(problem), { code: "HOST_TEXT_REFUSED" });
}

function snapshot(id) {
  const current = remoteHost.get(id);
  if (!current)
    throw new Error("Unknown host");
  const original = JSON.stringify(current);
  return {
    //WHEEL attaches SSH prompt callbacks at run time. Only compare and stage persisted data.
    current: JSON.parse(original),
    check() {
      if (JSON.stringify(remoteHost.get(id)) !== original)
        throw new Error("Host changed during review");
    }
  };
}

function broadcastHosts() {
  //existing handlers emit hostList only to the calling socket; MCP edits must reach every GUI
  getSio()?.emit("hostList", remoteHost.getAll().map(guiHost));
}

//Leave headroom for the MCP client's 60-second request deadline.
//Expiring this timer cannot cancel an operation already queued in WHEEL.
const ackTimeoutMs = 55000;
const ackTimeout = Symbol("ack timeout");

function projectOperation(projectRootDir, operation, clientID, owner, onLateRefusal, check, wish) {
  return new Promise((resolve, reject)=>{
    let expired = false;
    let acknowledged = false;
    const timer = setTimeout(()=>{
      expired = true;
      //eslint-disable-next-line no-use-before-define -- runs only after it is defined
      preparations.expired(projectOperationQueues.get(projectRootDir), ack);
      resolve(ackTimeout);
    }, ackTimeoutMs);
    const ack = (rt)=>{
      clearTimeout(timer);
      preparations.acknowledge(ack, rt === true, expired);
      if (expired && !acknowledged && rt !== true)
        onLateRefusal?.(refusalDetail(rt));
      acknowledged = true;
      resolve(rt);
    };
    if (operation === "runProject")
      preparations.watch(ack, owner, preparationReason);
    if (check)
      setPrecondition(ack, check, wish);
    onProjectOperation(clientID, projectRootDir, operation, ack).then((accepted)=>{
      if (accepted === false)
        ack(false);
    }, ()=>{
      clearTimeout(timer);
      reject(new Error("Project operation submission failed"));
    });
  });
}

/**The reason WHEEL gave for not doing an operation; undefined when it gave none. */
function refusalDetail(ack) {
  return ack instanceof Error ? ack.message : ack || undefined;
}

function componentStateNote({ state, timed_out: timedOut, run_rejected: rejected, stopping }) {
  if (rejected) {
    return {
      component_state_note: "This start request was rejected. Saved project and component states do not describe a run started by this request. Check project_status before retrying."
    };
  }
  if (timedOut && ["stopped", "failed", "unknown", "finished"].includes(state)) {
    return {
      component_state_note: "The wait timed out during startup. Saved project and component states may be from the previous run. Wait again in this session before retrying."
    };
  }
  if (stopping) {
    return { component_state_note: "The stop is still in progress. Component states are not final yet; call project_status again." };
  }
  if (state !== "stopped")
    return {};
  return {
    component_state_note: "Saved component states after a stop: what the stop interrupted is back at not-started and runs again on project_run; finished and failed components keep their state. The states do not confirm whether a process is active: WHEEL does not end a command started on a remote host without a job scheduler."
  };
}

async function collectComponents(projectRootDir) {
  await componentDirs(projectRootDir);
  const pj = await getProjectJson(projectRootDir);
  const out = [];
  for (const rel of Object.values(pj.componentPath)) {
    try {
      const c = await readJsonGreedy(path.resolve(projectRootDir, rel, componentJsonFilename));
      out.push({
        ID: c.ID,
        name: c.name,
        type: c.type,
        path: rel,
        state: c.state,
        host: c.host,
        //Batch jobs only, except the exit code. Absent until WHEEL has recorded them.
        //After a failed submission jobID can still be the one of an earlier run.
        ...(c.submission ? { submission: { code: c.submission.code, exit_code: c.submission.exit_code, detail: submitDetail(c.submission) } } : { jobID: c.jobID ?? undefined }),
        jobStatus: c.jobStatus ?? undefined,
        exitCode: c.rt ?? undefined,
        cases: await listCases(projectRootDir, pj.componentPath, c).catch(()=>{ return undefined; })
      });
    } catch {
      /*removed concurrently */
    }
  }
  return out;
}

//WHEEL asked a question only a browser can answer; MCP declined it (see ../prompts.js)
function declinedDetail(prompts) {
  return "WHEEL asked for input that MCP cannot give and the request was declined: "
    + prompts.map((p)=>{ return p.hint ? `${p.event} (${p.hint})` : p.event; }).join("; ");
}

function withPrompts(prompts) {
  return prompts.length > 0 ? { declined_prompts: prompts } : {};
}

/**A batch that a dying server left half done. */
async function unfinishedNote(root) {
  const originals = await unfinishedBatches(root).catch(()=>{
    return [];
  });
  if (originals.length === 0)
    return {};
  return { unfinished_batch: { originals, note: "WHEEL ended in the middle of a batch, so the workflow may be half changed. Tell your user before you go on: the files from before the batch are in these folders of the project, and nothing puts them back by itself. The user deletes them when they are not needed any more." } };
}

export function registerHostAndRunTools(server, clientID, actor) {
  const owner = Symbol();
  //Project ID -> {detail}: this session's last start request, when WHEEL refused it with a reason.
  //Without a reason WHEEL has left out a duplicate: another start is under way, so keep waiting.
  const refusals = new Map();
  const lateReasons = new Map();
  const started = new Set(); //projects of which this session started a run
  //----- (3) remote hosts
  server.registerTool("remotehost_list", { description: "List remote host settings.", inputSchema: {} }, wrap(async ()=>{
    return { hosts: remoteHost.getAll().map((h)=>{
      return { ...visibleHost(h), connectionAllowed: Boolean(access.view(h).generation) };
    }) };
  }));

  server.registerTool("remotehost_create", { description: "Request GUI approval to create a remote host setting." + KEYS, inputSchema: { host: HostSchema } }, wrap(async ({ host })=>{
    noSecrets(host);
    const h = { ...host, user: host.username };
    delete h.username;
    checkText(h);
    if (!await validateHostSetting(h)) {
      throw new Error("invalid host setting (see WHEEL log)");
    }
    return propose("create", null, visibleHost(h), async ()=>{
      if (remoteHost.getAll().some((row)=>{
        return row.name === h.name;
      }))
        throw new Error("Duplicate name");
      const id = await remoteHost.unshift(h);
      broadcastHosts();
      return { id, host: visibleHost(remoteHost.get(id)) };
    });
  }));

  server.registerTool("remotehost_update", { description: "Request GUI approval to update a remote host setting by id." + KEYS, inputSchema: { id: z.string(), changes: HostSchema.partial() } }, wrap(async ({ id, changes })=>{
    noSecrets(changes);
    const { current: cur, check } = snapshot(id);
    //Validation removes unrecognized fields. Never stage a lossy replacement.
    if (!canCopyHost(cur)) {
      throw Object.assign(new Error("This host has hidden settings. Create a new entry instead."), { code: "HOST_FIELDS_HIDDEN" });
    }
    const updated = { ...cur, ...changes, id };
    if (changes.username !== undefined) {
      updated.user = changes.username;
      delete updated.username;
    }
    checkText(updated);
    if (!await validateHostSetting(updated)) {
      throw new Error("invalid host setting (see WHEEL log)");
    }
    return propose("update", visibleHost(cur), visibleHost(updated), async ()=>{
      check();
      if (remoteHost.getAll().some((row)=>{
        return row.id !== id && row.name === updated.name;
      }))
        throw new Error("Duplicate name");
      access.revoke(id);
      await remoteHost.update(updated, true);
      broadcastHosts();
      return { host: visibleHost(remoteHost.get(id)) };
    });
  }));

  server.registerTool("remotehost_delete", { description: "Request GUI approval to delete a remote host setting by id.", inputSchema: { id: z.string() } }, wrap(async ({ id })=>{
    const { current, check } = snapshot(id);
    return propose("delete", visibleHost(current), null, async ()=>{
      check();
      access.revoke(id);
      await remoteHost.remove(id);
      broadcastHosts();
      return { deleted: id };
    });
  }));

  //----- (4) execution
  const ops = [
    ["project_run", "runProject", "Validate and start (or resume) the project. Returns once the run is accepted; then use project_wait / project_status. If accepted is false and ack_timed_out is not set, nothing was started: correct what detail says and call this again instead of waiting."],
    ["project_stop", "stopProject", "Stop a running project."],
    ["project_clean", "cleanProject", "Take back the states and results of the last run, so that project_run starts from the beginning. "
    + "Edits made after the last save or run: keep_edits true saves them first (as a commit that names who made them) and keeps them; use this when somebody corrected the project and wants to run it again. "
    + "Without it, your own edits are discarded, and edits of a person or another agent are refused with PERSON_CHANGES: nothing is changed, and would_be_lost lists them. Moved boxes are always kept. kept_edits in the answer says what was kept: tell your user. deleted_results names the files that are gone. "
    + "Refused while a run is being prepared or active. The answer has the new revision; older ones are refused afterwards.",
    { base_revision: z.number().int()
      .optional()
      .describe("Revision you have read. Set it to refuse the reset when anybody changed the project since."),
    keep_edits: z.boolean().optional()
      .describe("true: save the edits made after the last run and reset only its states and results") }],
    ["project_save", "saveProject", "Commit the current workflow as the saved state."]
  ];
  for (const [name, operation, description, more] of ops) {
    server.registerTool(name, {
      description: description + " If ack_timed_out is true, the operation may still run. Check project_status before retrying.",
      inputSchema: { project: P, ...more }
    }, wrap(async ({ project, base_revision, keep_edits })=>{
      const root = resolveProject(project);
      //WHEEL's queue drops a disallowed operation without ever acking it; answer now instead
      const id = projectID(root);
      if (operation === "runProject") {
        refusals.delete(id);
        lateReasons.delete(id);
      }
      //Remember the refusal for project_wait, but not while there is a run, or an earlier request
      //of this session that timed out and can still start one.
      const refused = (state, detail)=>{
        const pending = preparations.validating(projectOperationQueues.get(root), owner);
        if (operation === "runProject" && detail && !pending && !["preparing", "running"].includes(state))
          refusals.set(id, { detail });
        return { accepted: false, detail, state };
      };
      const before = await getProjectJson(root);
      if (!(allowedOperations[before.state] || []).includes(operation)) {
        const next = operation === "runProject" && before.state === "finished"
          ? ". Call project_clean first, with keep_edits: true if the project was changed after its last run"
          : "";
        return refused(before.state, `${operation} is not allowed in state ${before.state}${next}`);
      }
      //WHEEL acknowledges runs before asynchronous SSH setup. Report denial now,
      //then recheck in sshManager when the connection is opened or retrieved.
      if (operation === "runProject") {
        for (const { hostname } of await getHosts(root, null)) {
          const host = remoteHost.query("name", hostname);
          try {
            access.requireGrant(host ?? { id: "unregistered" });
          } catch {
            return refused(before.state, "SSH connection not allowed. Review the registered host in WHEEL.");
          }
        }
      }
      //cleaning would replace the component under the person's hands
      if (operation === "cleanProject")
        await assertProjectNotHeld(root);
      takeDeclinedPrompts(clientID()); //forget questions left over from earlier calls
      const wish = { keepEdits: keep_edits === true };
      const ack = await runAsActor(actor(), ()=>{
        return projectOperation(root, operation, clientID(), owner, (detail)=>{
          return lateReasons.set(id, detail);
        }, operation === "cleanProject" ? guardQueuedEdit(root, base_revision) : undefined, wish);
      });
      if (operation === "runProject" && (ack === true || ack === ackTimeout))
        started.add(root);
      //refused with details for the agent, see personWork.js
      if (["PERSON_CHANGES", "FILES_OF_OTHERS", "EDIT_IN_PROGRESS", "REVISION_CONFLICT", "PROJECT_MOVED", "NOT_FOUND", "UNDO_INCOMPLETE"].includes(ack?.code))
        throw ack;
      const pj = await getProjectJson(root);
      //WHEEL acks a cancelled question as success (e.g. clean with unsaved files keeps them)
      const prompts = takeDeclinedPrompts(clientID());
      if (ack === ackTimeout) {
        return { accepted: false, ack_timed_out: true, detail: "timeout waiting for ack", state: pj.state, ...withPrompts(prompts) };
      }
      const accepted = ack === true && prompts.length === 0;
      if (ack !== true && prompts.length === 0 && refusalDetail(ack))
        return refused(pj.state, await explainRefusal(root, refusalDetail(ack)));
      const detail = prompts.length > 0 ? declinedDetail(prompts) : (accepted ? undefined : ack);
      return { accepted, detail, state: pj.state, ...(accepted ? { revision: getRevision(root) } : {}), ...(accepted && wish.kept ? { kept_edits: wish.kept } : {}), ...(accepted && wish.deleted?.count ? { deleted_results: wish.deleted } : {}),
        ...(accepted && operation === "runProject" ? await unfinishedNote(root) : {}), ...withPrompts(prompts) };
    }));
  }

  server.registerTool("project_status", { description: "Project state and saved component states, with the scheduler's job ID, job status and exit code once known. After a stop, interrupted components are not-started again. submission says that a job was not submitted, or that this is not known (code unclear): then the job may exist, so never run again before the user has checked the queue. preparation_failed with detail means that the last run, started by an agent, failed before any task began. A parameter study or loop lists its cases: folder, parameter values and state of the first 20, and how many there are.", inputSchema: { project: P } }, wrap(async ({ project })=>{
    const root = resolveProject(project);
    const pj = await getProjectJson(root);
    const failed = pj.state === "not-started" && preparations.lastFailure(projectOperationQueues.get(root));
    return { state: pj.state, readOnly: Boolean(pj.readOnly), revision: getRevision(root), ...(failed ? { preparation_failed: true, ...failed } : {}),
      ...await unfinishedNote(root), components: await collectComponents(root), ...componentStateNote({ state: pj.state, stopping: isStopping(root) }), ...conditionIssue(root, pj.state) };
  }));

  server.registerTool("project_wait", {
    description: "After project_run, wait for startup and completion. Reports late run_rejected or preparation_failed once, to every wait the submitting session has open at that time. If preparation_failed is true, detail gives the reason, e.g. why SSH to a remote host failed; tell the user what to do before running again. If run_rejected is true, the start request did not start a run and there is nothing to wait for; detail gives the reason if it is known. When timed_out is true, the result is pending even if state still shows a previous stop or failure. If a component has submission, follow its detail: with code unclear the job may have been accepted, so do not run again before the user has checked the queue. Use project_status for an idle project. Lists the cases of a parameter study or loop like project_status. With a progress token, receive pending phase changes (sequence number, not percent).",
    inputSchema: { project: P, timeout_s: z.number().int()
      .min(1)
      .max(600)
      .default(120) }
  }, wrap(async ({ project, timeout_s }, { signal, _meta, sendNotification })=>{
    const progressToken = _meta?.progressToken;
    const root = resolveProject(project);
    const id = projectID(root);
    //the first operation on a project creates its queue: it may come after this wait
    const queue = ()=>{
      return projectOperationQueues.get(root);
    };
    const result = await waitForRun(async ()=>{
      return (await getProjectJson(root)).state;
    }, timeout_s * 1000, {
      signal,
      onProgress: progressToken === undefined
        ? undefined
        : (update)=>{
            return sendNotification({
              method: "notifications/progress",
              params: { progressToken, ...update }
            });
          },
      //a stop publishes "stopped" before the jobs are cancelled and the component states are settled
      isStarting: ()=>{ return isStarting(root) || isStopping(root) || preparations.validating(queue(), owner); },
      snapshot: async ()=>{ return { components: await collectComponents(root) }; },
      rejection: preparations.rejectionWaiter(queue, owner),
      refusal: ()=>{ return refusals.get(id); },
      failure: preparations.waiter(queue, owner)
    });
    if (result.run_rejected)
      result.detail ??= await explainRefusal(root, lateReasons.get(id));
    //A pending or rejected start can still show the previous run's failed state.
    const issue = result.timed_out || result.run_rejected || result.preparation_failed
      ? {}
      : conditionIssue(root, result.state);
    return { ...result, ...componentStateNote(result), ...issue, ...withPrompts(takeDeclinedPrompts(clientID())) };
  }));

  server.registerTool("component_log", {
    description: "History of a component's processes and jobs since project start: times, byte counts and exit status, never the output itself. Roles: task, checker; job (sent to a job scheduler, with its job_number; exit_code is what the scheduler reported); submit (a submission that gave no job number; state refused, unclear or not_sent). remote: true means that it ran on a remote host; state unknown means that WHEEL lost sight of it, not that it failed. Use project_status for saved states.",
    inputSchema: { project: P, component_id: z.string() }
  }, wrap(async ({ project, component_id })=>{
    const root = resolveProject(project);
    const pj = await getProjectJson(root);
    if (!Object.hasOwn(pj.componentPath, component_id))
      throw new Error("Unknown component");
    return { entries: componentLog(root, component_id) };
  }));

  server.registerTool("component_read_file", {
    description: "Read a text file from a component directory, e.g. a task's script or its output after a run. Output of a remote task is here only if the task lists it in include, and only after the task finished successfully. A parameter study or loop runs each case in a folder of its own: set case to read the results.",
    inputSchema: { project: P, component_id: z.string(), filename: z.string(), max_bytes: z.number().int()
      .min(0)
      .default(65536)
      .describe(`Return at most this many bytes; more than ${MAX_READ} counts as ${MAX_READ}. bytes in the answer is the size of the whole file.`),
    offset: z.number().int()
      .optional()
      .describe("Where to begin, in bytes (default 0). Negative: so many bytes before the end, e.g. -4000 for the last lines of a log. The answer then has the offset at which content begins."), case: z.string().optional()
      .describe("read the component's copy in this case of the parameter study or loop that it is or is inside of, as listed by project_wait and project_status, e.g. 'ps_n_10' (a study inside a study: 'ps_n_10/inner_m_1')") }
  }, wrap(async ({ project, component_id, filename, max_bytes, offset, case: oneCase })=>{
    const root = resolveProject(project);
    const own = await componentDir(root, component_id);
    const { componentPath } = await getProjectJson(root);
    const dir = oneCase === undefined ? own : (await caseDir(root, componentPath, component_id, oneCase)).dir;
    //WHEEL's records are refused, too: they hold what other programs printed (ssh, submit commands),
    //which is shown to people only.
    const { target, read } = await fileToRead(root, dir, filename);
    const { size, begin, part } = await read(max_bytes, offset).catch(async (err)=>{
      if (err.code !== "ENOENT")
        throw err;
      const present = (await fs.readdir(dir)).filter((name)=>{
        return ![componentJsonFilename, projectJsonFilename, ".git", "wheel.log"].includes(name);
      }).sort();
      const { host } = await readJsonGreedy(path.join(dir, componentJsonFilename));
      const remote = host && host !== "localhost" ? " This is a remote task: only files listed in its include property are copied back, after it finished successfully." : "";
      const { next } = await caseDir(root, componentPath, component_id, oneCase).catch(()=>{
        return {};
      });
      const hint = next ? ` This component runs in a folder of its own for each case: set case, e.g. '${next}'.` : "";
      throw Object.assign(new Error(`No file '${filename}' in this component${oneCase === undefined ? "" : ` in case '${oneCase}'`}. Present: ${present.slice(0, 50).join(", ") || "none"}${present.length > 50 ? `, ... (${present.length} in all)` : ""}.${remote}${hint}`), { code: "ENOENT" });
    });
    return { file: path.relative(root, target), bytes: size, ...(offset === undefined ? {} : { offset: begin }), content: part.toString("utf8") };
  }));
  return { hasRun: ()=>{
    return [...started].some(isUnderWay);
  } };
}
