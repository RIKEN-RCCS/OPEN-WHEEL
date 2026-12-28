import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, fileArea } from "./workflowScreen.js";

//settings of the parameter study editor other than the parameters: target files in a lower
//component, scatter and gather, and discarding the changes when the editor is closed.
//Replaces ps.cy.js lines 713, 734, 1170 and 1294 of the old E2E (ps-setting).

/**
 * make PS0 with task0 in it and open the parameter setting file of PS0
 * @param {object} page - Playwright page
 * @param {object} wheel - API fixture
 */
async function openParameterSetting(page, wheel) {
  const project = await wheel.createProject("PSsettings");
  await openProject(page, project.path);
  await dropComponent(page, "parameterStudy", { x: 450, y: 150 }, "PS0");
  await component(page, "PS0").locator("[data-cy=\"text-title\"]", { hasText: /^\s*PS0\s*$/ })
    .dblclick();
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await page.locator("header .v-breadcrumbs-item, .v-toolbar .v-breadcrumbs-item").first()
    .locator("button")
    .click();
  await expect(component(page, "PS0")).toHaveCount(1);
  await openProperty(page, "PS0");
  const area = await fileArea(page);
  await area.getByText("parameterSetting.json", { exact: true }).click();
  await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
  await expect(page.locator("[data-cy=\"rapid-parameter-parameter_editor\"]")).toBeVisible();
}

/**
 * choose a component in the component tree of the opened dialog
 * @param {object} dialog - locator of the dialog
 * @param {string} name - component name
 */
async function chooseComponent(dialog, name) {
  await dialog.locator("button", { hasText: new RegExp(`^\\s*${name}\\s*$`) }).click();
}

test.describe("parameter study editor settings", ()=>{
  test("a target file in a lower component is added and removed", async ({ page, wheel })=>{
    await openParameterSetting(page, wheel);
    await page.locator("[data-cy=\"target_files-add_target_file-btn\"]").click();
    const dialog = page.locator(".v-overlay__content").filter({ has: page.locator("[data-cy=\"target_files-ok-btn\"]") });
    await chooseComponent(dialog, "task0");
    await dialog.locator("[data-cy=\"target_files-target_file_name-text_field\"] input").fill("run.sh");
    await dialog.locator("[data-cy=\"target_files-ok-btn\"]").click();
    const table = page.locator("[data-cy=\"target_files-data-data_table\"]");
    await expect(table).toContainText("run.sh");
    await expect(table).toContainText("task0");
    await table.locator("tbody tr", { hasText: "run.sh" }).locator("[data-cy=\"action_row-delete-btn\"]")
      .click();
    await expect(table).not.toContainText("run.sh");
  });

  test("scatter and gather are added and removed, and the changes are discarded when the editor is closed", async ({ page, wheel })=>{
    await openParameterSetting(page, wheel);
    const scatter = page.locator("[data-cy=\"parameter_editor-scatter-gather_scatter\"]");
    const gather = page.locator("[data-cy=\"parameter_editor-gather-gather_scatter\"]");
    const dialog = page.locator(".v-overlay__content").filter({ has: page.locator("[data-cy=\"gather_scatter-ok-btn\"]") });

    //scatter: a file of PS0 to task0
    await scatter.locator("[data-cy=\"gather_scatter-add_new_setting_btn\"]").click();
    await dialog.locator("[data-cy=\"gather_scatter-srcName_text_field\"] input").fill("scatterSrc");
    await dialog.locator("[data-cy=\"gather_scatter-srcName_text_field\"] input").press("Tab");
    await chooseComponent(dialog, "task0");
    await dialog.locator("[data-cy=\"gather_scatter-dstName_text_field\"] input").fill("scatterDst");
    await dialog.locator("[data-cy=\"gather_scatter-dstName_text_field\"] input").press("Tab");
    await dialog.locator("[data-cy=\"gather_scatter-ok-btn\"]").click();
    await expect(scatter).toContainText("scatterSrc");
    await expect(scatter).toContainText("scatterDst");

    //gather: a file of task0 to PS0
    await gather.locator("[data-cy=\"gather_scatter-add_new_setting_btn\"]").click();
    await chooseComponent(dialog, "task0");
    await dialog.locator("[data-cy=\"gather_scatter-srcName_text_field\"] input").fill("gatherSrc");
    await dialog.locator("[data-cy=\"gather_scatter-srcName_text_field\"] input").press("Tab");
    await dialog.locator("[data-cy=\"gather_scatter-dstName_text_field\"] input").fill("gatherDst");
    await dialog.locator("[data-cy=\"gather_scatter-dstName_text_field\"] input").press("Tab");
    await dialog.locator("[data-cy=\"gather_scatter-ok-btn\"]").click();
    await expect(gather).toContainText("gatherSrc");

    //a gather setting is removed after the confirmation
    await gather.locator("tbody tr", { hasText: "gatherSrc" }).locator("[data-cy=\"action_row-delete-btn\"]")
      .click();
    await page.getByRole("button", { name: "Yes" }).click();
    await expect(gather).not.toContainText("gatherSrc");

    //close the editor without saving
    await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
    await page.getByRole("button", { name: /Discard changes and exit/i }).click();
    await expect(page.locator("[data-cy=\"rapid-parameter-parameter_editor\"]")).toHaveCount(0);

    //the scatter setting is not saved
    await page.locator("[data-cy=\"file_browser-edit_files-btn\"]").click();
    await expect(page.locator("[data-cy=\"rapid-parameter-parameter_editor\"]")).toBeVisible();
    await expect(scatter).not.toContainText("scatterSrc");
  });
});
