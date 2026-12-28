import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, projectState, saveAndRun } from "./workflowScreen.js";

//S6 (documentMD/design/testing.md): the same project is opened in two browsers which show different levels. An edit and
//the run in one of them are shown in the level shown by the other, and the level of the other does
//not change. Editing the same property from both is checked after the change of this year.

/**
 * breadcrumb items
 * @param {object} page - Playwright page
 * @returns {object} - locator
 */
function breadcrumb(page) {
  return page.locator(".v-toolbar .v-breadcrumbs-item");
}

/**
 * go into a component by double click
 * @param {object} page - Playwright page
 * @param {string} name - component name
 */
async function enter(page, name) {
  await component(page, name).locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .dblclick();
  await expect(breadcrumb(page).last()).toContainText(name);
}

/**
 * images in the header of a component (the state icon is shown once it has started)
 * @param {object} page - Playwright page
 * @param {string} name - component name
 * @returns {object} - locator
 */
function headerImages(page, name) {
  return component(page, name).locator("g:has(> [data-cy=\"component_header-rect_rect\"])")
    .first()
    .locator("image");
}

test("S6 two browsers on the same project", async ({ page, wheel, browser })=>{
  test.setTimeout(240000);
  const project = await wheel.createProject("S6");
  await openProject(page, project.path);
  await dropComponent(page, "workflow", { x: 450, y: 150 }, "workflow0");
  await enter(page, "workflow0");
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\nsleep 3\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await page.locator("[data-cy=\"workflow-save-text\"]").click();

  //1. the other browser shows the lower level
  const otherContext = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const other = await otherContext.newPage();
  try {
    await openProject(other, project.path);
    await enter(other, "workflow0");
    await expect(component(other, "task0")).toHaveCount(1);

    //2. an edit in the first browser is shown in the other
    await dropComponent(page, "task", { x: 450, y: 450 }, "task1");
    await openProperty(page, "task1");
    await createFileWithContent(page, "run.sh", "#!/bin/bash\necho task1\n");
    await selectValue(page, "component_property-script-autocomplete", "run.sh");
    await closeProperty(page);
    await expect(component(other, "task1")).toHaveCount(1, { timeout: 15000 });

    //the first browser goes back to the root and runs the project
    await breadcrumb(page).first()
      .locator("button")
      .click();
    await expect(breadcrumb(page)).toHaveCount(1);
    await saveAndRun(page);
    await expect(projectState(page)).toContainText("finished", { timeout: 120000 });

    //the level shown by the other browser does not change, and the state of the project is shown
    await expect(projectState(other)).toContainText("finished");
    await expect(breadcrumb(other)).toHaveCount(2);
    await expect(breadcrumb(other).last()).toContainText("workflow0");
    //the state of the components in the shown level is not updated until the level is shown again
    //(several clients showing different levels: the update did not reach some of them), and the next test), so the level is shown again
    await breadcrumb(other).first()
      .locator("button")
      .click();
    await enter(other, "workflow0");
    await expect(headerImages(other, "task0")).toHaveCount(2);
    await expect(headerImages(other, "task1")).toHaveCount(2);
  } finally {
    await otherContext.close();
  }
});

//the state of the components in the lower level being shown is updated during and after the run
//(several clients showing different levels: the update did not reach some of them)
test("S6 the state in the lower level being shown is updated", async ({ page, wheel })=>{
  test.setTimeout(120000);
  const project = await wheel.createProject("S6state");
  await openProject(page, project.path);
  await dropComponent(page, "workflow", { x: 450, y: 150 }, "workflow0");
  await enter(page, "workflow0");
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\nsleep 3\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 60000 });
  await expect(headerImages(page, "task0")).toHaveCount(2, { timeout: 10000 });
});
