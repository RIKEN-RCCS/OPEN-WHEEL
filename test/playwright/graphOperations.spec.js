import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, addInOutFile, dragWithMouse } from "./workflowScreen.js";

//operations on the graph which the scenarios do not use: an output file dropped on the header of
//a component, and cancelling a copy with the Escape key. The old E2E did them in
//test/cypress/e2e/workflow.cy.js and components/*.cy.js.

/**
 * right click a component and choose an item of the context menu
 * @param {object} page - Playwright page
 * @param {string} name - component name
 * @param {string} label - menu item
 */
async function contextMenu(page, name, label) {
  await component(page, name).locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .click({ button: "right" });
  await page.locator("svg#component-graph-svg g > text", { hasText: new RegExp(`^\\s*${label}\\s*$`) }).click();
}

test("an output file dropped on the header of a component becomes its input file of the same name", async ({ page, wheel })=>{
  const project = await wheel.createProject("graph");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 300, y: 150 }, "task0");
  await openProperty(page, "task0");
  await addInOutFile(page, "output", "out.txt");
  await closeProperty(page);
  await dropComponent(page, "task", { x: 700, y: 350 }, "task1");
  const sender = component(page, "task0").locator("[data-cy$=\"-fsender-0\"] polygon")
    .first();
  await dragWithMouse(page, sender, component(page, "task1").locator("[data-cy=\"component_header-rect_rect\"]"));
  await expect.poll(async ()=>{
    const task1 = (await wheel.getWorkflow(project)).descendants.find((e)=>{
      return e.name === "task1";
    });
    return task1.inputFiles.map((e)=>{
      return e.name;
    });
  }).toEqual(["out.txt"]);
});

test("Escape cancels a copy, and nothing is pasted", async ({ page, wheel })=>{
  const project = await wheel.createProject("graph");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 300, y: 150 }, "task0");
  await contextMenu(page, "task0", "copy");
  await page.keyboard.press("Escape");
  await page.locator("svg#component-graph-svg").click({ button: "right", position: { x: 900, y: 420 } });
  await expect(page.locator("svg#component-graph-svg g > text", { hasText: /^\s*paste\s*$/ })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+v");
  await page.waitForTimeout(1000);
  expect((await wheel.getWorkflow(project)).descendants).toHaveLength(1);
});
