/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Give every component its final state when a run is stopped.
 *
 * "not-started" is the state WHEEL itself gives a cancelled task, and the state its restart
 * rules expect: a rerun executes the component again. Components that had finished or failed
 * keep their state. "stage-out" is kept too: the job itself succeeded, and a rerun only
 * repeats the transfer.
 */
import path from "node:path";
import { glob } from "glob";
import { componentJsonFilename } from "../db/db.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { readComponentJson, writeComponentJson } from "../core/componentJsonIO.js";
import { eventEmitters } from "../core/global.js";
import { getLogger } from "../logSettings.js";
import { noteRunEnd } from "./runFiles.js";
import { beginRun, endStopping, isActive, markStopped, writesEnded } from "./stopWrites.js";

async function settle(root) {
  await writesEnded(root);
  const changed = [];
  for (const file of await glob(path.join("**", componentJsonFilename), { cwd: root })) {
    const dir = path.resolve(root, path.dirname(file));
    try {
      const component = await readComponentJson(dir);
      if (!isActive(component.state))
        continue;
      component.state = "not-started";
      await writeComponentJson(root, dir, component, true);
      changed.push({ dir, component });
    } catch (err) {
      getLogger(root).warn("could not reset the state of a stopped component", err);
    }
  }
  return changed;
}

/**Tell open screens and the webhook. Copies made for loop iterations are not on any screen. */
async function announce(root, changed) {
  const { componentPath } = await getProjectJson(root);
  const listed = new Set(Object.values(componentPath).map((rel)=>{
    return path.resolve(root, rel);
  }));
  const shown = changed.filter(({ dir })=>{
    return listed.has(dir);
  });
  const events = eventEmitters.get(root);
  for (const { component } of shown)
    events?.emit("componentStateChanged", component);
  //loaded late: the senders import modules that import this file
  const { sendTaskStateList, sendWorkflow } = await import("../handlers/senders.js");
  //a screen shows one level and ignores the others
  for (const level of new Set(shown.map(({ dir })=>{
    return path.dirname(dir);
  })))
    await sendWorkflow(null, root, level);
  await sendTaskStateList(root);
}

/**Stop a run and settle the saved states. remove() cancels the jobs (Dispatcher#remove). */
export async function stopRun(root, dispatcher, remove) {
  const undo = markStopped(root, dispatcher);
  try {
    await remove();
    await announce(root, await settle(root)).catch((err)=>{
      getLogger(root).warn("could not report the states after a stop", err);
    });
  } catch (err) {
    //a job may still be running: keep what is saved
    undo();
    throw err;
  } finally {
    await noteRunEnd(root);
    endStopping(root);
  }
}

export { beginRun };
