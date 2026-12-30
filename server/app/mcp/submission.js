/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * A job submission that gave no job number: keep the answer and show it.
 *
 * core/executerManager.js calls this instead of rejecting with a bare "submit command failed".
 * task.submission is saved with the component: {code, exit_code, reason, message, output}. The
 * panel shows message and output to the person; an agent gets submitDetail() only
 * (tools/hostAndRunTools.js), because output is text from another computer.
 *
 * An unclear answer uses WHEEL's own state "unknown" (err.jobStatusCheckFaild, as for a lost job
 * status) and is never submitted again by WHEEL.
 */
import path from "node:path";
import { notifyUser } from "../logSettings.js";
import { notSentReason, oneLine, readSubmitAnswer, submitMessage } from "./collab_core/remoteAnswers.js";
import { recordSubmission } from "./collab_core/componentLog.js";

/**ssh's own exit code 255 before the login: the command did not run, WHEEL may try again */
export const neverSent = (output)=>{
  return Boolean(notSentReason(output));
};

/**
 * @param {object} task - task component
 * @param {object} JS - the scheduler's entry of jobScheduler.json
 * @param {{rt?: number, err?: Error, output: string}} answer
 * @returns {Error} - to reject with
 */
export function submitFailure(task, JS, answer) {
  const result = readSubmitAnswer({ ...answer, reJobID: JS.reJobID });
  const output = oneLine(answer.output);
  task.submission = { ...result, message: submitMessage(result), ...(output ? { output } : {}) };
  delete task.forceRetry;
  recordSubmission(task.projectRootDir, task.ID, result);
  notifyUser(task.projectRootDir, `[${path.basename(task.workingDir)}] ${task.submission.message}${output ? `\u3000投入コマンドの答え: ${output}` : ""}`);
  const err = new Error(result.code === "unclear" ? "job submission unconfirmed" : "submit command failed");
  err.rt = answer.rt;
  if (result.code === "unclear") {
    err.jobStatusCheckFaild = true;
    err.submissionUnclear = true;
  }
  return err;
}
