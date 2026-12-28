import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, selectValue, connect, projectState, saveAndRun } from "./workflowScreen.js";

//E3 (documentMD/design/testing.md): operations which are not allowed are not accepted, and the workflow is not broken.

/**
 * the workflow on the server: names, and the links between them
 * @param {object} wheel - API fixture
 * @param {object} project - project
 * @returns {Promise<object>} - name -> names of the next components
 */
async function graphOnServer(wheel, project) {
  const wf = await wheel.getWorkflow(project);
  const nameOf = Object.fromEntries(wf.descendants.map((e)=>{
    return [e.ID, e.name];
  }));
  return Object.fromEntries(wf.descendants.map((e)=>{
    return [e.name, e.next.map((id)=>{
      return nameOf[id];
    })];
  }));
}

test("E3 operations which are not allowed", async ({ page, wheel })=>{
  test.setTimeout(240000);
  const project = await wheel.createProject("E3");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 120 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\nsleep 20\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await dropComponent(page, "task", { x: 450, y: 420 }, "task1");
  await openProperty(page, "task1");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho task1\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await connect(page, "task0", "task1");
  await page.locator("[data-cy=\"workflow-save-text\"]").click();
  const before = { task0: ["task1"], task1: [] };
  expect(await graphOnServer(wheel, project)).toEqual(before);

  //2. a name with a character which can not be used (a name used in the same level is checked in the
  //next test)
  await openProperty(page, "task1");
  await setName(page, "bad*name");
  //the field is shown as an error
  await expect(page.locator("[data-cy=\"component_property-name-text_field\"]")).toHaveClass(/v-input--error/);
  await closeProperty(page);
  await expect(component(page, "task1")).toHaveCount(1);
  expect(await graphOnServer(wheel, project)).toEqual(before);

  //3. a link to itself is not drawn
  await connect(page, "task0", "task0");
  await page.waitForTimeout(1000);
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(1);
  expect(await graphOnServer(wheel, project)).toEqual(before);
  //a link which makes a cycle can be drawn, and is shown by the validation check (checking it on
  //the client while editing is not implemented yet)
  await connect(page, "task1", "task0");
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(2);
  await page.locator("button:has(.mdi-check-outline)").click();
  const validationDialog = page.getByText("validation error detected!")
    .locator("xpath=ancestor::div[contains(@class, \"v-card\")][1]");
  await expect(validationDialog).toBeVisible({ timeout: 15000 });
  await expect(validationDialog).toContainText("cycle graph detected");
  await validationDialog.getByRole("button", { name: "close" }).click();
  //go back to the saved workflow
  await page.locator("button:has(.mdi-folder-refresh-outline)").click();
  await page.locator("[data-cy=\"versatile_dialog_revertProject-ok-btn\"]").click();
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(1);
  expect(await graphOnServer(wheel, project)).toEqual(before);

  //1. during the run, components can not be added, removed or changed
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("running", { timeout: 60000 });
  await page.locator("#task [data-cy=\"component_library-component-avatar\"]").dragTo(page.locator("svg#component-graph-svg"), { targetPosition: { x: 900, y: 300 } });
  await page.waitForTimeout(1000);
  await expect(page.locator("[data-cy=\"component-component_group-g\"]")).toHaveCount(2);
  await component(page, "task1").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task1\s*$/ })
    .click({ button: "right" });
  //the menu offers delete for a component which has not started, but the deletion is not done
  const deleteItem = page.locator("svg#component-graph-svg g > text", { hasText: /^\s*delete\s*$/ });
  if (await deleteItem.count() > 0) {
    await deleteItem.click();
    const confirm = page.getByRole("button", { name: "Delete" });
    if (await confirm.isVisible()) {
      await confirm.click();
    }
  }
  await page.waitForTimeout(1000);
  await expect(component(page, "task1")).toHaveCount(1);
  expect(await graphOnServer(wheel, project)).toEqual(before);
  await openProperty(page, "task1");
  await expect(page.locator("[data-cy=\"component_property-name-text_field\"] input")).toHaveAttribute("readonly", "");
  await closeProperty(page);

  //4. removing the running project on the home screen asks a confirmation
  await page.locator("[href=\"./home\"]").first()
    .click();
  const row = page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr").filter({ hasText: project.name });
  await row.locator("input[type=\"checkbox\"]").check();
  await page.locator("[data-cy=\"home-remove-btn\"]").click();
  //a confirmation is asked (removing it after the confirmation is possible; it was
  //removed without a warning)
  await expect(page.locator("[data-cy=\"buttons-remove-btn\"]")).toBeVisible();
  await page.locator("[data-cy=\"buttons-cancel-btn\"]").click();
  await page.waitForTimeout(1000);
  await expect(row).toHaveCount(1);

  //5. after all, the workflow is the same as before (also after reopening)
  await openProject(page, project.path);
  await expect(projectState(page)).toContainText("finished", { timeout: 120000 });
  expect(await graphOnServer(wheel, project)).toEqual(before);
  await expect(page.locator("[data-cy=\"component-component_group-g\"]")).toHaveCount(2);
});

//a name used by another component in the same level is rejected by the server (the screen showed an error
//but the name was changed on the server)
test("E3 a name used in the same level is not saved", async ({ page, wheel })=>{
  const project = await wheel.createProject("E3dup");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 120 }, "task0");
  await dropComponent(page, "task", { x: 450, y: 420 }, "task1");
  await openProperty(page, "task1");
  await setName(page, "task0");
  await expect(page.locator("[data-cy=\"component_property-name-text_field\"]")).toHaveClass(/v-input--error/);
  await closeProperty(page);
  await expect(component(page, "task1")).toHaveCount(1);
  await page.waitForTimeout(1000);
  expect(Object.keys(await graphOnServer(wheel, project)).sort()).toEqual(["task0", "task1"]);
});
