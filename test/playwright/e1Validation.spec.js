import { test, expect, openProject } from "./fixtures.js";
import { dropComponent, openProperty, closeProperty, createFileWithContent, replaceEditorContent, selectValue, expandPanel, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//E1 (documentMD/design/testing.md): a workflow which can be made on the screen but can not be run stops before the run,
//shows the errors and the components, and runs after the user fixes them.

/**
 * run, and get the rows of the validation error dialog
 * @param {object} page - Playwright page
 * @returns {Promise<string[]>} - text of the rows
 */
async function runAndGetErrors(page) {
  await saveAndRun(page);
  const dialog = page.getByText("validation error detected!")
    .locator("xpath=ancestor::div[contains(@class, \"v-card\")][1]");
  await expect(dialog).toBeVisible({ timeout: 30000 });
  const rows = await dialog.locator("tbody tr").allTextContents();
  await dialog.getByRole("button", { name: "close" }).click();
  await expect(page.getByText("validation error detected!")).toHaveCount(0);
  return rows;
}

test("E1 a workflow with errors stops before the run, and runs after fixing", async ({ page, wheel })=>{
  test.setTimeout(240000);
  const project = await wheel.createProject("E1");
  await openProject(page, project.path);

  //a task without a script
  await dropComponent(page, "task", { x: 450, y: 100 }, "task0");
  //a for loop which never ends
  await dropComponent(page, "for", { x: 450, y: 300 }, "for0");
  await openProperty(page, "for0");
  await expandPanel(page, "component_property-loop_set_for-panel_title");
  await page.locator("[data-cy=\"component_property-start_for-text_field\"] input").fill("3");
  await page.locator("[data-cy=\"component_property-end_for-text_field\"] input").fill("1");
  await page.locator("[data-cy=\"component_property-step_for-text_field\"] input").fill("1");
  await closeProperty(page);
  //a parameter study whose setting file is not JSON
  await dropComponent(page, "parameterStudy", { x: 450, y: 520 }, "PS0");
  await openProperty(page, "PS0");
  await createFileWithContent(page, "bad.json", "this is not JSON");
  await expandPanel(page, "component_property-ps-panel_title");
  await selectValue(page, "component_property-parameter_file-autocomplete", "bad.json");
  await closeProperty(page);

  //2. the run does not start, and the errors and the components are shown
  const rows = await runAndGetErrors(page);
  expect(rows).toHaveLength(3);
  expect(rows.find((e)=>{
    return e.includes("/task0");
  })).toContain("script is not specified");
  expect(rows.find((e)=>{
    return e.includes("/for0");
  })).toContain("infinite loop");
  expect(rows.find((e)=>{
    return e.includes("/PS0");
  })).toContain("parameter setting file");
  await expect(projectState(page)).toContainText("not-started");
  const wf = await wheel.getWorkflow(project);
  expect(wf.descendants.map((e)=>{
    return e.state;
  })).toEqual(["not-started", "not-started", "not-started"]);

  //3. fix one of them: the others are still shown
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho fixed > fixed.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  const rows2 = await runAndGetErrors(page);
  expect(rows2).toHaveLength(2);
  expect(rows2.join()).not.toContain("/task0");
  //no file is made by the stopped run
  await openProperty(page, "task0");
  await expect((await fileArea(page)).getByText("fixed.txt", { exact: true })).toHaveCount(0);
  await closeProperty(page);

  //fix the rest and run
  await openProperty(page, "for0");
  await expandPanel(page, "component_property-loop_set_for-panel_title");
  await page.locator("[data-cy=\"component_property-end_for-text_field\"] input").fill("5");
  await closeProperty(page);
  await openProperty(page, "PS0");
  await (await fileArea(page)).getByText("bad.json", { exact: true })
    .click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await replaceEditorContent(page, "bad.json", JSON.stringify({ version: 2, targetFiles: [], params: [{ keyword: "p", type: "list", list: ["a"] }], scatter: [], gather: [] }));
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await page.getByRole("button", { name: /Keep changes/i }).click();
  await closeProperty(page);
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });
});
