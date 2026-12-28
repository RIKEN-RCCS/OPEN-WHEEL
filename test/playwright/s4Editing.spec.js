import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, replaceEditorContent, selectValue, addInOutFile, connect, projectState, saveAndRun, cleanProject, fileArea } from "./workflowScreen.js";

//S4 (documentMD/design/testing.md): editing operations other than creating: copy, cut and paste (context menu and
//shortcut keys), deleting a component and a link, renaming, revert, read-only, and cleaning one
//component. Also checks the screen side of component-delete of the old Cypress E2E (removed).

/**
 * names of the components in the root workflow, from the server
 * @param {object} wheel - API fixture
 * @param {object} project - project
 * @returns {Promise<string[]>} - names
 */
async function namesOnServer(wheel, project) {
  return (await wheel.getWorkflow(project)).descendants.map((e)=>{
    return e.name;
  })
    .sort();
}

/**
 * choose an item of the context menu of a component
 * @param {object} page - Playwright page
 * @param {string} name - component name
 * @param {string} label - item of the menu
 */
async function contextMenu(page, name, label) {
  await component(page, name).locator("[data-cy=\"text-title\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .click({ button: "right" });
  await page.locator("svg#component-graph-svg g > text", { hasText: new RegExp(`^\\s*${label}\\s*$`) }).click();
}

/**
 * entries of the root directory of the project, from the server
 * @param {object} wheel - API fixture
 * @param {object} project - project
 * @returns {Promise<string[]>} - names
 */
async function rootEntries(wheel, project) {
  const list = await wheel.call("getFileList", project.path, { path: project.path, mode: "dir" });
  return list.map((e)=>{
    return e.name;
  });
}

test("S4 editing operations", async ({ page, wheel })=>{
  test.setTimeout(300000);
  const project = await wheel.createProject("S4");
  await openProject(page, project.path);

  await dropComponent(page, "task", { x: 450, y: 120 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho done > out.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await addInOutFile(page, "output", "out.txt");
  await closeProperty(page);
  await dropComponent(page, "task", { x: 450, y: 420 }, "task1");
  await openProperty(page, "task1");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho task1\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await page.locator("[data-cy=\"workflow-save-text\"]").click();

  //1. copy by the context menu, paste on the background
  await contextMenu(page, "task0", "copy");
  await page.locator("svg#component-graph-svg").click({ button: "right", position: { x: 900, y: 120 } });
  await page.locator("svg#component-graph-svg g > text", { hasText: /^\s*paste\s*$/ }).click();
  await expect(page.locator("[data-cy=\"component-component_group-g\"]")).toHaveCount(3);
  const afterCopy = await namesOnServer(wheel, project);
  expect(afterCopy).toHaveLength(3);
  const copied = afterCopy.find((e)=>{
    return !["task0", "task1"].includes(e);
  });
  //the copy has its own directory with the script
  expect(await rootEntries(wheel, project)).toContain(copied);

  //cut and paste by the shortcut keys moves the component (the number does not change)
  await component(page, "task1").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task1\s*$/ })
    .click();
  await closeProperty(page);
  await component(page, "task1").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task1\s*$/ })
    .click({ modifiers: [] });
  await closeProperty(page);
  await page.locator("svg#component-graph-svg").hover({ position: { x: 900, y: 420 } });
  await page.keyboard.press("ControlOrMeta+x");
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(async ()=>{
    return (await namesOnServer(wheel, project)).length;
  }).toBe(3);

  //2. delete a link and a component
  await connect(page, "task0", "task1");
  const links = page.locator("[data-cy=\"cubic-bezier-path\"]");
  await expect(links).toHaveCount(1);
  const box = await links.first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.locator("svg#component-graph-svg g > text", { hasText: /^\s*delete\s*$/ }).click();
  await expect(links).toHaveCount(0);
  await contextMenu(page, copied, "delete");
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(component(page, copied)).toHaveCount(0);
  await expect.poll(async ()=>{
    return rootEntries(wheel, project);
  }).not.toContain(copied);

  //3. rename
  await openProperty(page, "task1");
  await setName(page, "renamed");
  await closeProperty(page);
  await expect(component(page, "renamed")).toHaveCount(1);
  await expect.poll(async ()=>{
    return rootEntries(wheel, project);
  }).toContain("renamed");
  await page.locator("[data-cy=\"workflow-save-text\"]").click();

  //4. a change which is not saved is reverted
  await dropComponent(page, "task", { x: 900, y: 420 }, "task1");
  await page.locator("button:has(.mdi-folder-refresh-outline)").click();
  await page.locator("[data-cy=\"versatile_dialog_revertProject-ok-btn\"]").click();
  await expect(component(page, "task1")).toHaveCount(0);
  await expect.poll(async ()=>{
    return namesOnServer(wheel, project);
  }).toEqual(["renamed", "task0"]);

  //6. clean only one component after the run
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });
  await contextMenu(page, "task0", "clean");
  await expect.poll(async ()=>{
    const wf = await wheel.getWorkflow(project);
    return Object.fromEntries(wf.descendants.map((e)=>{
      return [e.name, e.state];
    }));
  }).toEqual({ task0: "not-started", renamed: "finished" });
  await openProperty(page, "task0");
  const area = await fileArea(page);
  await expect(area.getByText("run.sh", { exact: true })).toBeVisible();
  await expect(area.getByText("out.txt", { exact: true })).toHaveCount(0);
  await closeProperty(page);

  //5. read-only: a stopped project can not be edited until force edit
  await cleanProject(page);
  await expect(projectState(page)).toContainText("not-started", { timeout: 30000 });
  await openProperty(page, "renamed");
  await (await fileArea(page)).getByText("run.sh", { exact: true })
    .click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await replaceEditorContent(page, "run.sh", "#!/bin/bash\nsleep 60\n");
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await page.getByRole("button", { name: /Keep changes/i }).click();
  await closeProperty(page);
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("running", { timeout: 60000 });
  await page.locator("button:has(.mdi-stop)").click();
  await page.locator("[data-cy=\"versatile_dialog_stopProject-ok-btn\"]").click();
  await expect(projectState(page)).toContainText("read-only", { timeout: 60000 });
  await page.locator("#task [data-cy=\"component_library-component-avatar\"]").dragTo(page.locator("svg#component-graph-svg"), { targetPosition: { x: 900, y: 600 } });
  await page.waitForTimeout(1000);
  expect(await namesOnServer(wheel, project)).toEqual(["renamed", "task0"]);
  await page.locator("button:has(.mdi-pencil-lock-outline)").click();
  await page.locator("[data-cy=\"versatile_dialog_Are_you_sure_you_want_to_edit_read-only_project_?-ok-btn\"]").click();
  await expect(projectState(page)).not.toContainText("read-only");
  await dropComponent(page, "task", { x: 900, y: 600 }, "task1");
});
