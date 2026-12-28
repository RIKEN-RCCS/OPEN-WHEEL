import { randomUUID } from "node:crypto";
import path from "node:path";
import { test, expect } from "./fixtures.js";
import { dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//S5 (documentMD/design/testing.md): manage projects on the home screen: create, rename, change the description, export,
//remove from the list, remove, batch mode, import, and run the imported project.
//Also replaces export-import of the old Cypress E2E (removed).

/**
 * row of a project in the project list
 * @param {object} page - Playwright page
 * @param {string} name - project name
 * @returns {object} - locator
 */
function row(page, name) {
  return page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr")
    .filter({ has: page.locator("[data-cy=\"home-project_name-btn\"]", { hasText: new RegExp(`^\\s*${name}\\s*$`) }) });
}

/**
 * select a project by the check box of its row
 * @param {object} page - Playwright page
 * @param {string} name - project name
 */
async function select(page, name) {
  await row(page, name).locator("input[type=\"checkbox\"]")
    .check();
}

/**
 * create a project with the NEW dialog
 * @param {object} page - Playwright page
 * @param {string} name - project name
 * @param {string} description - description
 */
async function createOnScreen(page, name, description) {
  //with a project checked in the list, NEW made the project in its directory (fixed on main)
  for (const checked of await page.locator("[data-cy=\"home-project_list-data_table\"] tbody input[type=\"checkbox\"]:checked").all()) {
    await checked.uncheck();
  }
  await page.locator("[data-cy=\"home-new-btn\"]").click();
  await page.locator("[data-cy=\"home-project_name-text_field\"] input").fill(name);
  await page.locator("[data-cy=\"home-project_description-textarea\"] textarea:not([readonly])").fill(description);
  await page.locator("[data-cy=\"buttons-create-btn\"]").click();
  await expect(row(page, name)).toHaveCount(1);
  await expect(row(page, name).locator("[data-cy=\"home-path-span\"]")).toHaveText(`/root/${name}.wheel`);
}

/**
 * names of the entries shown in the file browser of the NEW dialog
 * @param {object} page - Playwright page
 * @param {string} name - entry name
 * @returns {Promise<number>} - number of the entries with the name
 */
async function countInNewDialog(page, name) {
  await page.locator("[data-cy=\"home-new-btn\"]").click();
  const browser = page.locator("[data-cy=\"home-file_browser-file_browser\"]");
  await expect(browser).toBeVisible();
  await expect(browser.getByRole("option").first()).toBeVisible();
  const count = await browser.getByText(name, { exact: true }).count();
  await page.locator("[data-cy=\"buttons-cancel-btn\"]").click();
  return count;
}

test("S5 project lifecycle on the home screen", async ({ page, wheel }, testInfo)=>{
  test.setTimeout(240000);
  const prefix = `S5_${randomUUID().slice(0, 8)}`;
  try {
    await page.goto("./home");
    await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });

    //1. create, rename and change the description
    await createOnScreen(page, `${prefix}_a`, "first description");
    await row(page, `${prefix}_a`).locator("[data-cy=\"home-project_name-btn\"]")
      .click();
    const nameField = page.locator("[data-cy=\"home-project_name-text_field\"] input");
    await nameField.fill(`${prefix}_main`);
    await nameField.press("Enter");
    await expect(row(page, `${prefix}_main`)).toHaveCount(1);
    await row(page, `${prefix}_main`).locator("[data-cy=\"home-project_description-btn\"]")
      .click();
    await page.locator("[data-cy=\"home-project_description-textarea\"] textarea:not([readonly])").fill("changed description");
    await page.locator("[data-cy=\"home-project_description_textarea_ok-btn\"]").click();
    await expect(row(page, `${prefix}_main`)).toContainText("changed description");

    //open it and make a task to run after the import
    await select(page, `${prefix}_main`);
    await page.locator("[data-cy=\"home-open-btn\"]").click();
    await page.waitForURL(/\/workflow/);
    await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
    await openProperty(page, "task0");
    await createFileWithContent(page, "run.sh", "#!/bin/bash\necho imported > imported.txt\n");
    await selectValue(page, "component_property-script-autocomplete", "run.sh");
    await closeProperty(page);
    //the server writes the edited file 10 seconds after the last edit, and saving the project
    //did not wait for it (the content before the edit was committed)
    await page.waitForTimeout(11000);
    await page.locator("[data-cy=\"workflow-save-text\"]").click();
    await page.locator("[href=\"./home\"]").first()
      .click();
    await expect(row(page, `${prefix}_main`)).toHaveCount(1);

    //2. export (download)
    await select(page, `${prefix}_main`);
    await page.locator("[data-cy=\"home-export-btn\"]").click();
    await page.locator("[data-cy=\"export-dialog-name-field\"] input").fill("tester");
    await page.locator("[data-cy=\"export-dialog-email-field\"] input").fill("tester@example.com");
    await page.locator("[data-cy=\"export-dialog-memo-field\"] textarea").first()
      .fill("memo of the export");
    const downloadPromise = page.waitForEvent("download");
    await page.locator("[data-cy=\"buttons-ok-btn\"]").click();
    const download = await downloadPromise;
    const archive = path.join(testInfo.outputDir, download.suggestedFilename());
    await download.saveAs(archive);
    expect(download.suggestedFilename()).toBe(`WHEEL_project_${prefix}_main.tgz`);

    //3. remove from list keeps the files, remove deletes them, and batch mode
    await createOnScreen(page, `${prefix}_b`, "");
    await createOnScreen(page, `${prefix}_c`, "");
    await select(page, `${prefix}_b`);
    await page.locator("[data-cy=\"home-remove_from_list-btn\"]").click();
    await page.locator("[data-cy=\"buttons-remove-btn\"]").click();
    await expect(row(page, `${prefix}_b`)).toHaveCount(0);
    expect(await countInNewDialog(page, `${prefix}_b.wheel`)).toBe(1);

    await page.locator("[data-cy=\"home-batch_mode-btn\"]").click();
    await select(page, `${prefix}_main`);
    await select(page, `${prefix}_c`);
    await page.locator("[data-cy=\"home-remove-btn\"]").click();
    await page.locator("[data-cy=\"buttons-remove-btn\"]").click();
    await expect(row(page, `${prefix}_main`)).toHaveCount(0);
    await expect(row(page, `${prefix}_c`)).toHaveCount(0);
    await page.locator("[data-cy=\"home-batch_mode-btn\"]").click();
    expect(await countInNewDialog(page, `${prefix}_main.wheel`)).toBe(0);
    expect(await countInNewDialog(page, `${prefix}_c.wheel`)).toBe(0);

    //4. import the downloaded archive
    await page.locator("[data-cy=\"home-import-btn\"]").click();
    await page.locator("[data-cy=\"import_dialog-file_browser\"]").getByText("./", { exact: true })
      .first()
      .click();
    await page.locator("[data-cy=\"import_dialog-upload_file-input\"] input").setInputFiles(archive);
    await page.locator("[data-cy=\"import_dialog-ok-btn\"]").click();
    const warningOK = page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]");
    await warningOK.click();
    await expect(row(page, `${prefix}_main`)).toHaveCount(1, { timeout: 30000 });
    await expect(row(page, `${prefix}_main`)).toContainText("changed description");

    //5. open the imported project and run it
    await select(page, `${prefix}_main`);
    await page.locator("[data-cy=\"home-open-btn\"]").click();
    await page.waitForURL(/\/workflow/);
    //the warning is shown again when the imported project is opened
    await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
    await saveAndRun(page);
    await expect(projectState(page)).toContainText("finished", { timeout: 120000 });
    //the script exported with the project ran
    await openProperty(page, "task0");
    await expect((await fileArea(page)).getByText("imported.txt", { exact: true })).toBeVisible();
    await closeProperty(page);
  } finally {
    //remove the projects made on the screen (including the one removed only from the list)
    const list = await wheel.call("getProjectList");
    const ids = list.filter((e)=>{
      return e.name.startsWith(prefix);
    }).map((e)=>{
      return e.id;
    });
    if (ids.length > 0) {
      await wheel.call("removeProjects", ids);
    }
    //the project removed only from the list is put back to the list by opening it, and removed
    await page.request.post("./workflow", { form: { project: `/root/${prefix}_b.wheel` } }).catch(()=>{});
    const list2 = await wheel.call("getProjectList");
    const ids2 = list2.filter((e)=>{
      return e.name.startsWith(prefix);
    }).map((e)=>{
      return e.id;
    });
    if (ids2.length > 0) {
      await wheel.call("removeProjects", ids2);
    }
  }
});
