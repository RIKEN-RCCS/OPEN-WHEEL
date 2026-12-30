/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * A person's "cleanup project" clears the project's edit queue. The queue then drops what waits and
 * tells its callers "removed" as if that were a result, and it forgets who waits for the edit that
 * is running. Here every caller gets the outcome of its own edit, or a refusal.
 */
/**
 * @param {Function} submit - (exec) => Promise, puts exec into the queue
 * @param {Function} edit - the edit
 */
export function answeredEdit(submit, edit) {
  return new Promise((resolve, reject)=>{
    submit(async ()=>{
      try {
        resolve(await edit());
      } catch (err) {
        reject(err);
      }
    }).then(()=>{
      //without effect after the edit has answered
      reject(Object.assign(new Error("A person cleaned the project before this edit began. Nothing of it was applied. Read the project again before you repeat it."), { code: "EDIT_DROPPED" }));
    }, reject);
  });
}
