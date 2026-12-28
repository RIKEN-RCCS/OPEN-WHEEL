/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { test as base, expect } from "@playwright/test";

//every T3 test fails if the page reports a Vue warning or an uncaught exception
//(the gallery runs the development build of Vue, which reports warnings on the console)
export const test = base.extend({
  vueWarnings: [async ({ page }, use)=>{
    const messages = [];
    page.on("console", (msg)=>{
      if (msg.text().includes("[Vue warn]")) {
        messages.push(msg.text());
      }
    });
    page.on("pageerror", (err)=>{
      messages.push(`pageerror: ${err.message}`);
    });
    await use(messages);
    expect(messages, "Vue warnings and uncaught exceptions").toEqual([]);
  }, { auto: true }]
});
export { expect };
