/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * collab_core - tell an AI agent what a person changed since the agent's last call.
 *
 * MCP clients are free to ignore server notifications, but an agent always reads the answer
 * to its own call. So the answer carries the news: nothing to subscribe to, nothing to poll.
 * No WHEEL imports: works on any RevisionLog-like changesSince().
 */
const SHOWN = 20;

export class PersonChanges {
  constructor({ personActor = "gui" } = {}) {
    this.personActor = personActor;
    this.seen = new Map();
  }

  /**
   * what a person changed after the revision this agent last heard of; remembers the current one.
   * The first call on a document only sets the starting point: the agent has seen nothing yet.
   * @param {string} docId - document
   * @param {Function} changesSince - (revision) => {revision, changes, truncated}
   * @returns {null|{count:number, incomplete:boolean, changes:Array}} null when there is nothing to tell
   */
  news(docId, changesSince) {
    const last = this.seen.get(docId);
    const { revision, changes, truncated } = changesSince(last ?? 0);
    this.seen.set(docId, revision);
    if (last === undefined)
      return null;
    const own = changes.filter((e)=>{
      return e.actor === this.personActor;
    });
    if (own.length === 0 && !truncated)
      return null;
    const size = { count: own.length, incomplete: truncated || own.length > SHOWN };
    //The sentence belongs to the data: some MCP clients give the model only structuredContent.
    return { message: personChangesText(size), ...size, changes: own.slice(-SHOWN).map(({ revision: r, op, at, detail })=>{
      return { revision: r, op, at, ...detail && { detail } };
    }) };
  }

  /**the revision up to which news() has told this agent; undefined before the first call */
  lastTold(docId) {
    return this.seen.get(docId);
  }

  /**the agent has just been given everything up to this revision by other means */
  caughtUp(docId, revision) {
    this.seen.set(docId, revision);
  }
}

/**plain words for the agent, next to the structured list */
export function personChangesText({ count, incomplete }) {
  const what = count
    ? `A person changed this project on the screen since your last call (${count} ${count === 1 ? "change" : "changes"}${incomplete ? ", list incomplete" : ""}).`
    : "This project may have been changed on the screen since your last call; the change log no longer covers it.";
  return `${what} Read workflow_get before you edit further. Keep the person's changes; do not undo them unless you are asked to.`;
}
