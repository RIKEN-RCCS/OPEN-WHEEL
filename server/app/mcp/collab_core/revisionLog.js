/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * collab_core - generic, framework-free building blocks for "AI agent + human edit
 * the same document concurrently" over MCP. No WHEEL imports.
 *
 *
 *   RevisionLog   per-document revision counter + bounded change log + actor tracking
 *   applyAtomic   run N operations in one serialized slot with snapshot/rollback
 *   stepwiseHooks opt-in per-operation progress display for applyAtomic
 *   bearerGuard   constant-time Bearer-token check for an HTTP MCP endpoint
 *   rejectSecretKeys  refuse password/passphrase-like fields in agent input
 */
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { timingSafeEqual } from "node:crypto";

export class RevisionConflict extends Error {
  constructor(docId, baseRevision, currentRevision, changes, beforeStart = false) {
    super(beforeStart
      ? `revision conflict: base_revision=${baseRevision} was not read from this server run (it has restarted). Current revision=${currentRevision}. Re-read and retry.`
      : `revision conflict: base_revision=${baseRevision} but current revision=${currentRevision}. Re-read and retry.`);
    this.code = "REVISION_CONFLICT";
    this.docId = docId;
    this.currentRevision = currentRevision;
    this.changes = changes;
    this.beforeStart = beforeStart;
  }
}

export class RevisionLog {
  /**
   * @param {object} [opts]
   * @param {number} [opts.maxLog] - change-log entries kept per document
   * @param {string} [opts.defaultActor] - actor for edits outside runAsActor()
   * @param {Function} [opts.onChange] - (docId, entry) => void, e.g. broadcast to GUIs
   * @param {number} [opts.firstRevision] - revision of a document not yet edited in this process.
   *   Revisions are kept in memory only: pass a number above every one an earlier process can have
   *   given out (e.g. the start time in ms), or a revision read before a restart may match again
   */
  constructor({ maxLog = 200, defaultActor = "gui", onChange = null, firstRevision = 0 } = {}) {
    this.maxLog = maxLog;
    this.defaultActor = defaultActor;
    this.onChange = onChange;
    this.firstRevision = firstRevision;
    this.store = new AsyncLocalStorage();
    this.revisions = new Map();
    this.logs = new Map();
  }

  runAsActor(actor, fn) {
    return this.store.run({ actor }, fn);
  }

  currentActor() {
    const s = this.store.getStore();
    return s ? s.actor : this.defaultActor;
  }

  /**
   * bind fn to the caller's actor before handing it to a job queue. A queue worker runs jobs
   * in the async context of whoever woke it, so without this a queued GUI edit can be
   * recorded as the agent's (or the reverse).
   */
  bindToCaller(fn) {
    return AsyncResource.bind(fn);
  }

  get(docId) {
    return this.revisions.get(docId) ?? this.firstRevision;
  }

  /**record one successful edit; call while holding the document's serial slot */
  bump(docId, op, detail = null) {
    const revision = this.get(docId) + 1;
    this.revisions.set(docId, revision);
    const entry = { revision, actor: this.currentActor(), op, at: new Date().toISOString(), detail };
    if (!this.logs.has(docId)) {
      this.logs.set(docId, []);
    }
    const log = this.logs.get(docId);
    log.push(entry);
    if (log.length > this.maxLog) {
      log.splice(0, log.length - this.maxLog);
    }
    if (this.onChange) {
      try {
        this.onChange(docId, entry);
      } catch {
        /*notification must never break an edit */
      }
    }
    return revision;
  }

  /**Drop history when the underlying document is deleted. */
  forget(docId) {
    this.logs.delete(docId);
    this.revisions.delete(docId);
  }

  since(docId, sinceRevision) {
    return (this.logs.get(docId) || []).filter((e)=>{
      return e.revision > sinceRevision;
    });
  }

  /**
   * changes after baseRevision, oldest first, plus whether the bounded log lost some of them
   * @param {string} docId - document
   * @param {number} baseRevision - revision the caller last saw
   * @returns {{revision:number, base_revision:number, changes:Array, truncated:boolean, oldest_retained:number|null}}
   */
  changesSince(docId, baseRevision) {
    const revision = this.get(docId);
    const changes = this.since(docId, baseRevision);
    const kept = this.logs.get(docId) || [];
    //missing history: entries were dropped past maxLog, or the base is ahead of this log (server restarted)
    const truncated = baseRevision > revision || (revision > baseRevision && (changes.length === 0 || changes[0].revision > baseRevision + 1));
    return { revision, base_revision: baseRevision, changes, truncated, oldest_retained: kept.length ? kept[0].revision : null };
  }

  /**throw RevisionConflict if baseRevision is a number and stale */
  assert(docId, baseRevision) {
    if (typeof baseRevision === "number" && baseRevision !== this.get(docId)) {
      throw new RevisionConflict(docId, baseRevision, this.get(docId), this.since(docId, baseRevision), baseRevision < this.firstRevision);
    }
  }
}

/**
 * apply operations all-or-nothing inside a caller-provided serial slot
 * @param {object} p
 * @param {Function} p.serialize - (fn) => Promise, runs fn exclusively for the document
 * @param {Function} p.snapshot - async () => token
 * @param {Function} p.restore - async (token) => string|undefined, a sentence for the caller; when it throws,
 *   the error says that the batch is left half done
 * @param {Array} p.operations - operations
 * @param {Function} p.apply - async (op, ctx) => result
 * @param {Function} [p.before] - async () => void, checks run inside the slot (revision, state)
 * @param {Function} [p.after] - async (results, ctx) => any, runs only on success
 * @param {Function} [p.afterEach] - async (result, op, i, ctx) => void, runs after each successful
 *   operation inside the slot (e.g. show progress); a throw fails the batch like a failed operation
 * @param {Function} [p.afterRollback] - async (error, ctx) => void, runs after restore (e.g. show the
 *   restored state); its own errors are ignored so the original error is reported
 * @returns {Promise<{results:Array, ctx:object, after:any}>}
 */
export async function applyAtomic({ serialize, snapshot, restore, operations, apply, before, after, afterEach, afterRollback }) {
  return serialize(async ()=>{
    if (before) {
      await before();
    }
    const token = await snapshot();
    const ctx = {};
    const results = [];
    try {
      for (const [i, op] of operations.entries()) {
        try {
          results.push(await apply(op, ctx));
          if (afterEach) {
            await afterEach(results[i], op, i, ctx);
          }
        } catch (e) {
          e.message = `operation #${i} (${op.op}) failed: ${e.message}`;
          throw e;
        }
      }
    } catch (e) {
      try {
        const note = await restore(token);
        e.rolledBack = true;
        e.message = `${e.message} -- whole batch rolled back, nothing was applied${note ? `. ${note}` : ""}`;
      } catch (left) {
        e.code = "UNDO_INCOMPLETE";
        e.message = `${e.message} -- the batch could not be undone completely: ${left.message}`;
      }
      if (afterRollback) {
        await Promise.resolve().then(()=>{
          return afterRollback(e, ctx);
        })
          .catch(()=>{});
      }
      throw e;
    }
    return { results, ctx, after: after ? await after(results, ctx) : undefined };
  });
}

/**The pause between operations, made shorter where all pauses together would take longer than maxMs. */
export function pauseWithin(maxMs, stepMs = 0, count = 1) {
  return count > 1 ? Math.min(stepMs, Math.floor(maxMs / (count - 1))) : stepMs;
}

const clock = ()=>{
  return performance.now();
};

/**
 * applyAtomic hooks that show each operation as it lands (opt-in progress display for a human)
 * @param {object} p
 * @param {number} p.stepMs - pause after every operation but the last; <= 0 disables (returns {})
 * @param {number} p.count - number of operations in the batch
 * @param {Function} p.notify - async (phase, i) => void; phase "step" after operation i, "rollback" after restore
 * @param {Function} [p.delay] - async (ms) => void
 * @param {number} [p.maxMs] - no more pauses after this time, work included: people's edits wait for the batch
 * @param {Function} [p.now] - () => ms
 * @returns {{afterEach?:Function, afterRollback?:Function}} spread into applyAtomic's arguments
 */
export function stepwiseHooks({ stepMs, count, notify, maxMs = 30000, now = clock, delay = (ms)=>{
  return new Promise((r)=>{
    setTimeout(r, ms);
  });
} }) {
  if (!(stepMs > 0)) {
    return {};
  }
  const start = now();
  return {
    afterEach: async (result, op, i)=>{
      await notify("step", i);
      if (i < count - 1 && now() - start < maxMs) {
        await delay(stepMs);
      }
    },
    afterRollback: ()=>{ return notify("rollback"); }
  };
}

/**constant-time "Authorization: Bearer <token>" check */
export function bearerMatches(expected, header) {
  if (!expected || typeof header !== "string" || !header.startsWith("Bearer ")) {
    return false;
  }
  const given = Buffer.from(header.slice(7).trim());
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

const SECRET_KEY = /pass(word|phrase)?|secret|token|private.?key/i;

/**throw if obj has a secret-looking key (allowList keys are permitted, e.g. "keyFile") */
export function rejectSecretKeys(obj, allowList = []) {
  const pending = [obj];
  const seen = new WeakSet();
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || seen.has(value))
      continue;
    seen.add(value);

    for (const [k, child] of Object.entries(value)) {
      if (SECRET_KEY.test(k) && !allowList.includes(k)) {
        const err = new Error("secret fields are not accepted from an AI agent");
        err.code = "SECRET_REFUSED";
        throw err;
      }
      pending.push(child);
    }
  }
}
