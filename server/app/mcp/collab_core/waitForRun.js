/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { setTimeout as sleep } from "node:timers/promises";

//An agent may send project_run and project_wait together, and the wait may arrive first. Give the
//run this long to arrive before an earlier refusal is taken for the last word.
const REFUSAL_GRACE_MS = 500;

/**
 * A successful run acknowledgement can precede the first persisted state change.
 * refusal: () => {detail} while the caller's last start request stands refused, else undefined.
 * Nothing will start then, so the wait ends, unless something is starting or active all the same.
 */
export async function waitForRun(readState, timeoutMs, {
  signal,
  onProgress,
  now = ()=>{ return performance.now(); },
  delay = sleep,
  failure,
  rejection,
  refusal,
  snapshot,
  isStarting = ()=>{ return false; }
} = {}) {
  const start = now();
  let observedStart = false;
  let lastPhase;
  let progress = 0;
  for (;;) {
    signal?.throwIfAborted();
    //A resume can still expose the previous terminal state. Sample before
    //reading so a publication during the read cannot make a stale result final.
    const wasStarting = isStarting();
    const state = await readState();
    signal?.throwIfAborted();
    const starting = wasStarting || isStarting();
    const elapsed = now() - start;
    const rejected = rejection?.available();
    const failed = !rejected && state === "not-started" && failure?.available();
    const active = state === "preparing" || state === "running";
    if (active)
      observedStart = true;
    const standing = rejected || failed || starting || active || observedStart ? undefined : refusal?.();
    const refused = standing && elapsed >= REFUSAL_GRACE_MS;
    const pending = starting || active || (state === "not-started" && !observedStart) || Boolean(standing);
    if (rejected || failed || refused || !pending || elapsed >= timeoutMs) {
      //Keep the notice available while building a response that can still fail.
      const details = snapshot ? await snapshot() : undefined;
      signal?.throwIfAborted();
      const result = { state, timed_out: pending && !rejected && !failed && !refused, waited_s: Math.round(elapsed / 1000), ...details };
      if (rejected || failed) {
        //A newer run may have superseded this outcome.
        if (!(rejected ? rejection : failure).take())
          continue;
        result[rejected ? "run_rejected" : "preparation_failed"] = true;
        const detail = rejected ? undefined : failure.detail?.();
        if (detail)
          result.detail = detail;
      } else if (refused) {
        //A new request may have arrived meanwhile.
        if (refusal() !== standing)
          continue;
        Object.assign(result, { run_rejected: true, detail: standing.detail });
      }
      return result;
    }
    //Report observations, not an estimate of the fraction of work finished.
    //"waiting" is for a run that has not begun, not for the tidying up after its end.
    const phase = active ? state : observedStart ? lastPhase : "waiting";
    if (onProgress && phase !== lastPhase) {
      lastPhase = phase;

      try {
        await onProgress({ progress: ++progress, message: phase });
      } catch {
        //A lost optional notification must not change the polling result.
      }
      signal?.throwIfAborted();
    }
    const remaining = Math.max(0, timeoutMs - (now() - start));
    await delay(Math.min(active ? 1000 : 100, remaining), undefined, { signal });
  }
}

//The operation queue and dispatcher receive the same acknowledgement callback.
//Keep only a session-local symbol, status flags and the reason that the caller's describe() made of
//a failure for an agent to read. Never the error itself: it can hold credentials.
export function preparationTracker() {
  const attempts = new WeakMap();
  const current = new WeakMap();
  //An expired request may still be queued behind a different session's run.
  //Follow the same attempt across dequeue without displacing the active run.
  const queued = new WeakMap();
  const lastFailure = new WeakMap(); //queue -> reason, until the next operation begins
  const superseded = new WeakMap(); //acknowledgement of an operation -> what its begin() ended
  function lookup(queue, owner) {
    return queued.get(owner)?.get(queue) ?? current.get(queue);
  }
  //Each waiter follows the attempt that was current when it was created, or else the next one of its
  //session: a wait can arrive before its run, even before the project has a queue. All waiters open when
  //the outcome is reported get it, once each. Otherwise it depended on the moment of the poll
  //whether the second one kept waiting for a finished run or ended without a reason.
  function consumeOnce(queueNow, owner, flag) {
    let queue;
    let attempt;
    let told = false;
    function follow() {
      const kept = attempt?.owner === owner
        && (told || attempt.pending || attempt.failed || attempt.rejected || lookup(queue, owner) === attempt);
      if (kept)
        return;
      queue = typeof queueNow === "function" ? queueNow() : queueNow;
      attempt = queue && lookup(queue, owner);
    }
    follow();
    //An older poll must never consume a newer run's outcome.
    const available = ()=>{
      follow();
      return Boolean(!told && attempt?.[flag] && attempt.owner === owner
        && (attempt.reported || lookup(queue, owner) === attempt));
    };
    function take() {
      if (!available())
        return false;
      told = attempt.reported = true;
      if (queued.get(owner)?.get(queue) === attempt)
        queued.get(owner).delete(queue);
      else if (current.get(queue) === attempt) current.delete(queue);
      return true;
    }
    return { available, take, detail: ()=>{
      return attempt?.detail;
    } };
  }
  return {
    watch(ack, owner, describe) {
      attempts.set(ack, { owner, describe, failed: false, pending: true, rejected: false });
    },
    expired(queue, ack) {
      const attempt = attempts.get(ack);
      if (!queue || !attempt?.pending || current.get(queue) === attempt)
        return;
      if (!queued.has(attempt.owner))
        queued.set(attempt.owner, new WeakMap());
      queued.get(attempt.owner).set(queue, attempt);
    },
    acknowledge(ack, accepted, expired) {
      const attempt = attempts.get(ack);
      //Dispatch errors can call the same callback after validation succeeded.
      if (!attempt?.pending)
        return;
      attempt.pending = false;
      attempt.rejected = expired && !accepted && !attempt.failed;
    },
    validating(queue, owner) {
      const attempt = queue && lookup(queue, owner);
      return attempt?.owner === owner && attempt?.pending === true;
    },
    begin(queue, ack) {
      if (!queue)
        return;
      const attempt = attempts.get(ack);
      if (!attempt && ack)
        superseded.set(ack, { queue, attempt: current.get(queue), failure: lastFailure.has(queue) && { detail: lastFailure.get(queue) } });
      lastFailure.delete(queue);
      if (attempt) {
        attempt.queue = queue;
        const pending = queued.get(attempt.owner)?.get(queue);
        if (pending === attempt || pending?.rejected)
          queued.get(attempt.owner).delete(queue);
        current.set(queue, attempt);
      } else current.delete(queue); //A GUI operation or cleanup supersedes the run.
    },

    /**The operation was refused and changed nothing: what begin() ended goes on. */
    refused(ack) {
      const { queue, attempt, failure } = superseded.get(ack) ?? {};
      superseded.delete(ack);
      if (!queue || current.has(queue))
        return;
      if (attempt)
        current.set(queue, attempt);
      if (failure && !lastFailure.has(queue))
        lastFailure.set(queue, failure.detail);
    },
    fail(ack, err) {
      const attempt = attempts.get(ack);
      if (!attempt)
        return;
      attempt.detail = attempt.describe?.(err);
      if (attempt.queue)
        lastFailure.set(attempt.queue, attempt.detail);
      attempt.failed = true;
    },

    /**{detail} while the project's last operation is an agent's run that failed in preparation */
    lastFailure: (queue)=>{ return queue && lastFailure.has(queue) ? { detail: lastFailure.get(queue) } : undefined; },
    waiter: (queue, owner)=>{ return consumeOnce(queue, owner, "failed"); },
    rejectionWaiter: (queue, owner)=>{ return consumeOnce(queue, owner, "rejected"); }
  };
}

export const preparations = preparationTracker();
