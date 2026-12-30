/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//In the memory of this server: one component for each connection that edits.
export class EditLeases {
  #owners = new Map();
  #serial = 0;
  #clock;
  #ttl;

  constructor({ now = ()=>{ return performance.now(); }, ttl = 30000 } = {}) {
    if (!Number.isSafeInteger(ttl) || ttl <= 0)
      throw new RangeError("Invalid lease duration");
    this.#clock = now;
    this.#ttl = ttl;
  }

  #prune(now) {
    for (const [owner, entry] of this.#owners) {
      if (entry.until <= now)
        this.#owners.delete(owner);
    }
  }

  acquire(owner, project, component) {
    const now = this.#clock();
    this.#prune(now);
    if (this.#owners.has(owner))
      return { code: "ALREADY_EDITING" };

    for (const entry of this.#owners.values()) {
      if (entry.project === project && entry.component === component)
        return { code: "EDIT_IN_PROGRESS" };
    }
    const lease = ++this.#serial;
    this.#owners.set(owner, { project, component, lease, until: now + this.#ttl });
    return { lease, ttl: this.#ttl };
  }

  renew(owner, lease) {
    const now = this.#clock();
    this.#prune(now);
    const entry = this.#owners.get(owner);
    if (!entry || entry.lease !== lease)
      return false;
    entry.until = now + this.#ttl;
    return true;
  }

  disconnect(owner) {
    this.#owners.delete(owner);
  }

  /**Components held in a project: [{ owner, component, left (ms) }] */
  list(project) {
    const now = this.#clock();
    this.#prune(now);
    return [...this.#owners].filter(([, entry])=>{
      return entry.project === project;
    })
      .map(([owner, { component, until }])=>{ return { owner, component, left: until - now }; });
  }
}
