import path from "node:path";
import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, createFileWithContent, replaceEditorContent, fileArea } from "./workflowScreen.js";

//operations of the file area of the property panel: directories, files with serial numbers,
//removing and uploading files, and switching the component while the panel is open.
//The old E2E (test/cypress/e2e/components/*.cy.js, "ファイル操作エリア") did them for each type.

/**
 * create a directory or a file with the buttons of the file area
 * @param {object} page - Playwright page
 * @param {"dir"|"file"} kind - kind
 * @param {string} name - name
 */
async function create(page, kind, name) {
  await page.locator(`[data-cy="file_browser-new_${kind}-btn"]`).click();
  const dialog = page.locator("[data-cy=\"file_browser-dialog-dialog\"]");
  await dialog.locator("[data-cy=\"file_browser-input-text_field\"] input").fill(name);
  await dialog.locator("button")
    .first()
    .click();
  await expect(dialog).toHaveCount(0);
}

test.describe("file area", ()=>{
  let project;
  test.beforeEach(async ({ page, wheel })=>{
    project = await wheel.createProject("files");
    await openProject(page, project.path);
    await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
    await openProperty(page, "task0");
    await fileArea(page);
  });

  test("files with serial numbers are shown as one item, and its contents are shown when it is opened", async ({ page })=>{
    for (const name of ["data_1", "data_2", "data_3"]) {
      await create(page, "file", name);
    }
    //the list is grouped when it is read again
    await closeProperty(page);
    await openProperty(page, "task0");
    const area = await fileArea(page);
    await expect(area.getByText("data_*", { exact: true })).toBeVisible();
    await expect(area.getByText("data_1", { exact: true })).toHaveCount(0);
    await area.getByText("data_*", { exact: true }).click();
    await expect(area.getByText("data_2", { exact: true })).toBeVisible();
  });

  test("a file in a new directory is removed after the confirmation", async ({ page })=>{
    const area = await fileArea(page);
    await create(page, "dir", "dir0");
    await area.getByText("dir0", { exact: true }).click();
    await create(page, "file", "a.txt");
    await expect(area.getByText("a.txt", { exact: true })).toBeVisible();
    await area.getByText("a.txt", { exact: true }).click();
    await page.locator("[data-cy=\"file_browser-remove_file-btn\"]").click();
    const dialog = page.locator("[data-cy=\"file_browser-dialog-dialog\"]");
    await expect(dialog).toContainText("Are you sure you want to delete a.txt ?");
    await dialog.locator("button")
      .first()
      .click();
    await expect(area.getByText("a.txt", { exact: true })).toHaveCount(0);
  });

  for (const kind of ["file", "dir"]) {
    test(`the name of a new ${kind} can be typed at once, without clicking the field`, async ({ page })=>{
      await page.locator(`[data-cy="file_browser-new_${kind}-btn"]`).click();
      const input = page.locator("[data-cy=\"file_browser-input-text_field\"] input");
      await expect(input).toBeFocused();
      await page.keyboard.type("typed");
      await expect(input).toHaveValue("typed");
    });
  }

  test("a file is uploaded", async ({ page })=>{
    const chooser = page.waitForEvent("filechooser");
    await page.locator("[data-cy=\"file_browser-upload-btn\"]").click();
    await (await chooser).setFiles(path.resolve(import.meta.dirname, "fixtures/uploadTestFile.txt"));
    await expect((await fileArea(page)).getByText("uploadTestFile.txt", { exact: true })).toBeVisible({ timeout: 20000 });
  });

  test("the files of another component are shown when it is clicked while the panel is open", async ({ page })=>{
    await create(page, "file", "only_in_task0.txt");
    await closeProperty(page);
    await dropComponent(page, "task", { x: 450, y: 450 }, "task1");
    await openProperty(page, "task0");
    const area = await fileArea(page);
    await expect(area.getByText("only_in_task0.txt", { exact: true })).toBeVisible();
    //click task1 on the graph without closing the panel
    await component(page, "task1").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task1\s*$/ })
      .click({ force: true });
    await expect(page.locator("[data-cy=\"component_property-name-text_field\"] input")).toHaveValue("task1");
    await expect(area.getByText("only_in_task0.txt", { exact: true })).toHaveCount(0);
  });
});

/**
 * open a file of the file area in the text editor
 * @param {object} page - Playwright page
 * @param {object} area - locator of the file area
 * @param {string} name - file name
 */
async function openInEditor(page, area, name) {
  //the file may be selected already; a click on a selected file deselects it
  const edit = page.locator("[data-cy=\"file_browser-edit_files-btn\"]");
  if (await edit.isDisabled()) {
    await area.getByText(name, { exact: true }).click();
  }
  await edit.click();
}

test("the changes in the text editor are discarded when it is closed with discard", async ({ page, wheel })=>{
  const project = await wheel.createProject("files");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "saved\n");
  //the editor writes the file 10 seconds after the last edit
  await page.waitForTimeout(11000);
  const area = await fileArea(page);
  await openInEditor(page, area, "run.sh");
  await replaceEditorContent(page, "run.sh", "edited\n");
  await page.locator("[data-cy=\"workflow-text_editor_close-btn\"]").click();
  await page.getByRole("button", { name: /Discard changes and exit/i }).click();
  await expect(page.locator("[data-cy=\"component_property-property-navigation_drawer\"]")).toBeVisible();
  await openInEditor(page, area, "run.sh");
  await expect(page.getByRole("tab", { name: "run.sh" })).toBeVisible();
  await expect(page.locator("#editor .ace_line").first()).toHaveText("saved");
});

test("the file area of a storage shows its storage path", async ({ page, wheel })=>{
  const project = await wheel.createProject("files");
  await openProject(page, project.path);
  await dropComponent(page, "storage", { x: 450, y: 150 }, "storage0");
  await openProperty(page, "storage0");
  const field = page.locator("[data-cy=\"component_property-directory_path-text_field\"] input");
  await field.fill("/root");
  await field.press("Tab");
  await closeProperty(page);
  await openProperty(page, "storage0");
  const area = await fileArea(page);
  await expect(area.getByText(".ssh", { exact: true })).toBeVisible();
});
