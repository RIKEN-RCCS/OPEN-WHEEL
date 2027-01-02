/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Keep only fixed-size metadata of processes and jobs. Never retain output or error text.
const projects = new Map();

export function clearComponentLogs(root) {
  projects.delete(root);
}

export function componentLog(root, id) {
  return (projects.get(root)?.components.get(id) ?? []).map((row)=>{
    return { ...row };
  });
}

function execution(root) {
  if (!projects.has(root)) {
    if (projects.size >= 32)
      projects.delete(projects.keys().next().value);
    projects.set(root, { components: new Map() });
  }
  return projects.get(root);
}

//Retain only the first rejecting component's ID. Parent loops rethrow the
//same error, and their IDs must not replace the original source.
export class ConditionScriptRequired extends Error {
  constructor() {
    super("Apptainer requires a condition script file instead of inline JavaScript");
  }
}

export function recordConditionIssue(root, id, error, field) {
  if (root && typeof id === "string" && id && error instanceof ConditionScriptRequired) {
    const label = field === "retryCondition"
      ? "retry condition"
      : field === "manualFinishCondition" ? "completion condition" : "condition";
    execution(root).issue ??= { id, label };
  }
}

export function conditionIssue(root, state) {
  const issue = projects.get(root)?.issue;
  if (state !== "failed" || !issue)
    return {};
  return { condition_issue: {
    code: "condition_script_required",
    component_id: issue.id,
    hint: `Apptainer requires a condition script. Put the script in this component and set the ${issue.label} to its filename.`
  } };
}

function addEntry(root, id, row) {
  const { components } = execution(root);
  if (!components.has(id)) {
    if (components.size >= 256)
      components.delete(components.keys().next().value);
    components.set(id, []);
  }
  const entries = components.get(id);
  entries.push(row);
  if (entries.length > 16)
    entries.shift();
}

export function observeTask(task, child, role) {
  const { projectRootDir: root, ID: id } = task;
  if (!root || !id)
    return;
  const row = { role: role === "checker" ? "checker" : "task", started: new Date().toISOString(), stdout_bytes: 0, stderr_bytes: 0, state: "running" };
  addEntry(root, id, row);

  for (const stream of ["stdout", "stderr"]) {
    child[stream].on("data", (chunk)=>{
      row[stream + "_bytes"] += Buffer.byteLength(chunk);
    });
  }
  //Late events only update the original row, even after cleanup or a new run.
  child.once("error", ()=>{
    row.state = "error";
    row.ended = new Date().toISOString();
  });
  child.once("close", (code, signal)=>{
    if (row.state === "error")
      return;
    row.state = signal ? "interrupted" : code === 0 ? "finished" : "failed";
    row.exit_code = code;
    row.ended = new Date().toISOString();
  });
}

/**
 * A task on a remote host, or a job that its scheduler has accepted: the same record as for a local process.
 * @param {object} task - task component instance
 * @param {string} role - "task" (run over SSH) or "job"
 * @param {Function} run - starts or follows it; its argument takes each piece of output
 * @returns {Promise<number|null>} what run gives; its error is passed on
 */
export async function observeRemote(task, role, run) {
  const { projectRootDir: root, ID: id } = task;
  const row = { role, remote: true, started: new Date().toISOString(), state: "running" };
  if (role === "job")
    row.job_number = String(task.jobID).slice(0, 64);
  else
    row.output_bytes = 0; //SSH gives stdout and stderr together
  if (root && id)
    addEntry(root, id, row);

  try {
    const rt = await run((chunk)=>{
      row.output_bytes += Buffer.byteLength(chunk);
    });
    //null: WHEEL stopped following it, because the run was stopped
    row.state = rt === null ? "interrupted" : Number(rt) === 0 ? "finished" : "failed";
    if (rt !== null)
      row.exit_code = Number(rt);
    return rt;
  } catch (err) {
    //a job scheduler's failure code, or a connection that was lost: then the end is not known
    row.state = err instanceof Error ? "unknown" : "failed";
    //the failure code is a word such as FAILED; the exit status of the job is left in the task
    if (row.state === "failed" && role === "job" && Number.isInteger(task.rt))
      row.exit_code = task.rt;
    throw err;
  } finally {
    row.ended = new Date().toISOString();
  }
}

/**A job submission that gave no job number: fixed codes only, as in remoteAnswers.js. */
export function recordSubmission(root, id, { code, exit_code: exitCode, job_number: number }) {
  if (!root || !id)
    return;
  const at = new Date().toISOString();
  addEntry(root, id, { role: "submit", started: at, ended: at, state: code, ...(exitCode === undefined ? {} : { exit_code: exitCode }), ...(number ? { job_number: number } : {}) });
}
