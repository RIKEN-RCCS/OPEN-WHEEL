/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//T3: parts of the workflow graph in a real browser (SVG layout)
import { test, expect } from "./fixtures.js";

test("the labels of the right click menu start at the left edge of the items", async ({ mount, page }, testInfo)=>{
  const component = await mount("graph/ContextMenu");
  await expect(component.getByText("delete")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("context_menu.png") });
  const offsets = await component.locator("svg text").evaluateAll((texts)=>{
    return texts.map((text)=>{
      return text.getBoundingClientRect().left - text.previousElementSibling.getBoundingClientRect().left;
    });
  });
  expect(offsets).toHaveLength(3);

  for (const offset of offsets) {
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThanOrEqual(10);
  }
});
