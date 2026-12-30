/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * What a task on a remote host cannot be started with. Checked before a run, so that the person or
 * agent gets the reason at once. The command line is built from the same functions.
 */
import { environment, options, word } from "./collab_core/remoteShell.js";

/**
 * @param {object} component - task, stepjobTask or bulkjobTask
 * @returns {string|null} - the reason
 */
export function remoteTextProblem(component) {
  if (!component.host || component.host === "localhost")
    return null;

  try {
    word(component.script, "The script");
    word(component.checker ?? "", "The checker");
    environment(component.env);
    if (component.useJobScheduler) {
      options(component.submitOption, "The submit options");
      options(component.sourceScript, "The source script");
      word(component.queue ?? "", "The queue");
    }
    for (const name of [...component.include ?? [], ...component.exclude ?? []])
      word(name, "The name in include or exclude");
  } catch (err) {
    return err.message;
  }
  return null;
}
