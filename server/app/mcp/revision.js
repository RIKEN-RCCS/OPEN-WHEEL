/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * WHEEL binding of the generic collab_core RevisionLog.
 *
 * Every successful edit of a project - GUI (handlers/workflowEditor.js generalHandler)
 * or AI agent (MCP tools) - bumps the project's revision once, while holding the
 * project's serial edit queue slot. Anything not run inside runAsActor() is "gui".
 * Each change is broadcast to open GUIs as the Socket.IO event "wheelRevision",
 * and as a readable "wheelChangeNotice" (who changed what, see changeNotice.js); each operation
 * of a stepwise batch (step_notify_ms) also sends "wheelActivity" while the batch is running.
 *
 * Revisions live in memory. They start at the time this server started (ms since 1970), not at 0:
 * with at most one edit per ms a later start is always above every revision an earlier run gave
 * out, so a revision read before a restart never matches after it. This needs no file that could
 * be lost or lag behind an edit, and it also refuses edits based on files changed while WHEEL
 * was stopped. (It assumes the clock is not set back between two starts.)
 */
import { projectList } from "../db/db.js";
import { emitAll } from "../handlers/commUtils.js";
import { RevisionLog } from "./collab_core/revisionLog.js";
import { publishChange } from "./changeNotice.js";

const personEditListeners = [];
//These change neither what the workflow does nor how it is connected.
const NOT_AN_EDIT = ["updateComponentPos", "uploadFile"];

/**tell the listener (project ID or path, revision) of every edit of the graph that a person made on the screen */
export function onPersonEdit(listener) {
  personEditListeners.push(listener);
}

const log = new RevisionLog({
  firstRevision: Date.now(),
  onChange: (key, entry)=>{
    const projectRootDir = projectList.getAll().find((row)=>{
      return row.id === key;
    })?.path ?? key;
    emitAll(projectRootDir, "wheelRevision", entry).catch(()=>{});
    publishChange(projectRootDir, entry);
    if (entry.actor === "gui" && !NOT_AN_EDIT.includes(entry.op)) {
      for (const listener of personEditListeners)
        listener(key, entry.revision);
    }
  }
});

export const runAsActor = log.runAsActor.bind(log);
export const currentActor = log.currentActor.bind(log);
export const bindToCaller = log.bindToCaller.bind(log);

/**Use the project identity across directory changes. Unlisted GUI projects use their path. */
function identity(root) {
  return projectList.getAll().find((row)=>{
    return row.path === root;
  })?.id ?? root;
}

export const getRevision = (root)=>{
  return log.get(identity(root));
};
export const bumpRevision = (root, op, detail)=>{
  return log.bump(identity(root), op, detail);
};

/**Changes after base, with truncated=true when the bounded log no longer covers them. */
export const changesSince = (root, base)=>{
  return log.changesSince(identity(root), base);
};
export const assertRevision = (root, base)=>{
  return log.assert(identity(root), base);
};
//the revision at which all edits of the project were last committed or reset
const saved = new Map();
export const markSaved = (root, revision = getRevision(root))=>{
  saved.set(identity(root), revision);
};

/**Changes since then. known=false when the log does not reach back that far. */
export const changesSinceSaved = (root)=>{
  const base = saved.get(identity(root));
  const { changes, truncated } = changesSince(root, base ?? 0);
  return { known: base !== undefined && !truncated, changes };
};
export const forgetRevision = (id)=>{
  saved.delete(id);
  return log.forget(id);
};

/**Progress inside one queued edit, before its revision exists: "wheelActivity" to open GUIs. */
export function announceActivity(root, actor, op, detail) {
  return emitAll(root, "wheelActivity", { actor, op, at: new Date().toISOString(), detail }).catch(()=>{});
}

/**Capture identity before queueing. A renamed directory may already belong to another project. */
export function guardQueuedEdit(root, base) {
  const id = projectList.getAll().find((row)=>{
    return row.path === root;
  })?.id;
  return ()=>{
    const current = id && projectList.get(id);
    if (!current) {
      throw Object.assign(new Error("Project no longer listed"), { code: "NOT_FOUND" });
    }
    log.assert(id, base);
    if (current.path !== root) {
      throw Object.assign(new Error("Project moved while waiting. Re-read by project ID and retry."), { code: "PROJECT_MOVED" });
    }
    return id;
  };
}
