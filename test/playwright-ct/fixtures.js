/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
/*global window*/
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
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
  }, { auto: true }],
  //with WHEEL_COVERAGE=1 (coverage-tools/README.md), save the coverage of the instrumented client at the end
  //of the test, with that of the client in T4 (test/playwright/fixtures.js)
  clientCoverage: [async ({ page }, use)=>{
    await use();
    if (!process.env.WHEEL_COVERAGE) {
      return;
    }
    const json = await page.evaluate(()=>{
      return JSON.stringify(window.__coverage__);
    });
    if (typeof json !== "string") {
      return;
    }
    const dir = path.resolve(import.meta.dirname, "../coverage-output/client");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `playwright-ct-${randomUUID()}.json`), json);
  }, { auto: true }]
});
export { expect };
