/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//The other end of templates.js: the same settings of nunjucks as in WHEEL's dispatcher.
import { parentPort } from "node:worker_threads";
import nunjucks from "nunjucks";
import { closeTemplates } from "./expressions.js";

nunjucks.configure({ autoescape: true });
closeTemplates(nunjucks);

parentPort.on("message", ({ template, values })=>{
  let answer;
  try {
    answer = { text: nunjucks.renderString(template, values) };
  } catch (err) {
    answer = { error: err.message };
  }
  parentPort.postMessage(answer);
});
