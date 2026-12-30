/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Fill in the templates of a study outside of the server's own thread. A template can hold loops: one
 * with billions of rounds kept the server from answering anybody. Needs nunjucks, no other WHEEL imports.
 *
 * One worker fills in one template after the other. It is ended when one takes longer than LIMIT_MS or
 * needs more than LIMIT_MB, and a new one is started for the next.
 */
import { Worker } from "node:worker_threads";

export const LIMIT_MS = 20000;
const LIMIT_MB = 512;

let worker = null;
let waiting = null; //{ resolve, reject } of the template that is being filled in
let last = Promise.resolve();

/**Its listeners stay for its whole life: without any, a worker is not heard any more. */
function startWorker() {
  const own = new Worker(new URL("./templateWorker.js", import.meta.url), { env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: LIMIT_MB } });
  const lost = (err)=>{
    if (worker !== own)
      return;
    worker = null;
    waiting?.reject(err);
  };
  own.on("message", ({ text, error })=>{
    if (error === undefined)
      waiting?.resolve(text);
    else waiting?.reject(new Error(error));
  });
  own.on("error", (err)=>{
    lost(err.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Error(`A template needs more than ${LIMIT_MB} MB of memory and was stopped.`) : err);
  });
  own.on("exit", ()=>{
    lost(new Error("The program that fills in templates has ended."));
  });
  return own;
}

async function inWorker(template, values) {
  worker ??= startWorker();
  const own = worker;
  //while it works, it keeps the process running
  own.ref();
  let timer;
  try {
    return await new Promise((resolve, reject)=>{
      waiting = { resolve, reject };
      timer = setTimeout(()=>{
        worker = null;
        void own.terminate();
        reject(Object.assign(new Error(`A template took longer than ${LIMIT_MS / 1000} s to fill in and was stopped. Look for loops in the target files of the study.`), { code: "TEMPLATE_TOO_LONG" }));
      }, LIMIT_MS);
      own.postMessage({ template, values });
    });
  } finally {
    clearTimeout(timer);
    waiting = null;
    own.unref();
  }
}

/**Promise.all, but only when all have ended: a failed step writes nothing afterwards. */
export async function allEnded(promises) {
  await Promise.allSettled(promises);
  return Promise.all(promises);
}

/**
 * In place of nunjucks.renderString.
 * @param {string} template - text with {{ }} and {% %}
 * @param {object} values - the parameters
 * @returns {Promise<string>} the text with the values
 */
export function fillTemplate(template, values) {
  if (!/\{[{%#]/.test(template))
    return Promise.resolve(template);
  const mine = last.then(()=>{
    return inWorker(template, { ...values });
  });
  last = mine.catch(()=>{});
  return mine;
}
