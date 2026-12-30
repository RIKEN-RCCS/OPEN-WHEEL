import path from "node:path";
import { test, expect, openProject } from "./fixtures.js";
import { component, dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//operations which the old E2E (Cypress) ran and the scenarios do not: the host mapping of an
//imported project (importProject.cy.js), cleaning a component with unsaved files (task.cy.js), and
//a page which does not exist

const importedName = "WHEEL_IMPORT_TEST_PROJECT";

/**
 * remove the imported project, if any
 * @param {object} wheel - API fixture
 */
async function removeImported(wheel) {
  const list = await wheel.call("getProjectList");
  const ids = list.filter((e)=>{
    return e.name === importedName;
  }).map((e)=>{
    return e.id;
  });
  if (ids.length > 0) {
    await wheel.call("removeProjects", ids);
  }
}

test.describe("import", ()=>{
  test.beforeEach(async ({ wheel })=>{
    await removeImported(wheel);
  });
  test.afterEach(async ({ wheel })=>{
    await removeImported(wheel);
  });

  test("the host of the components is replaced with the host chosen in the host map dialog", async ({ page, wheel })=>{
    await page.goto("./home");
    await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });
    await page.locator("[data-cy=\"home-import-btn\"]").click();
    await page.locator("[data-cy=\"import_dialog-file_browser\"]").getByText("./", { exact: true })
      .first()
      .click();
    //the archive has task0 whose host is "testServer", which is not registered
    await page.locator("[data-cy=\"import_dialog-upload_file-input\"] input").setInputFiles(path.resolve(import.meta.dirname, "fixtures/importProjectE2Etest.tgz"));
    await page.locator("[data-cy=\"import_dialog-ok-btn\"]").click();
    await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();

    const hostMap = page.locator("[data-cy=\"hostmap_dialog-dialog\"]");
    await expect(hostMap).toBeVisible({ timeout: 30000 });
    await expect(page.locator("[data-cy=\"hostmap_dialog-header_oldname-text_field\"]")).toContainText("hostname in project archive");
    await expect(page.locator("[data-cy=\"hostmap_dialog-header_newname-text_field\"]")).toContainText("newly assigned host");
    await expect(hostMap.locator("input").nth(0)).toHaveValue("testServer");
    await hostMap.locator("input").nth(1)
      .fill("localhost");
    await page.locator("[data-cy=\"versatile_dialog_Hostmapping-ok-btn\"]").click();

    let project;
    await expect.poll(async ()=>{
      project = (await wheel.call("getProjectList")).find((e)=>{
        return e.name === importedName;
      });
      return project;
    }, { timeout: 30000 }).toBeTruthy();
    const wf = await wheel.getWorkflow(project);
    const task0 = wf.descendants.find((e)=>{
      return e.name === "task0";
    });
    expect(task0.host).toBe("localhost");

    //the warning of an imported project is shown when it is opened
    await openProject(page, project.path);
    await expect(page.locator(".v-overlay__content").filter({ hasText: "Depending on" })).toBeVisible();
  });
});

test.describe("clean a component with unsaved files", ()=>{
  /**
   * make a task with a file which is not saved (not committed) yet, and clean the task
   * @param {object} page - Playwright page
   * @param {object} wheel - API fixture
   * @returns {Promise<object>} locator of the dialog of the unsaved files, and the project
   */
  async function cleanWithUnsavedFile(page, wheel) {
    const project = await wheel.createProject("unsaved");
    await openProject(page, project.path);
    await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
    await openProperty(page, "task0");
    await createFileWithContent(page, "run.sh", "#!/bin/bash\necho done\n");
    await selectValue(page, "component_property-script-autocomplete", "run.sh");
    await closeProperty(page);
    //a component can be cleaned after it ran
    await saveAndRun(page);
    await expect(projectState(page)).toContainText("finished", { timeout: 60000 });
    //a file made after the run is not saved (committed) yet
    await openProperty(page, "task0");
    await createFileWithContent(page, "unsaved.txt", "unsaved\n");
    //the editor writes the file 10 seconds after the last edit
    await page.waitForTimeout(11000);
    await closeProperty(page);
    await component(page, "task0").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task0\s*$/ })
      .click({ button: "right" });
    await page.locator("svg#component-graph-svg g > text", { hasText: /^\s*clean\s*$/ }).click();
    const dialog = page.locator(".v-overlay__content").filter({ hasText: "unsaved files" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("cell", { name: /unsaved\.txt/ })).toBeVisible();
    return { dialog, project };
  }

  test("discard all changes removes the file", async ({ page, wheel })=>{
    const { dialog } = await cleanWithUnsavedFile(page, wheel);
    await dialog.getByRole("button", { name: "discard all changes" }).click();
    await expect(dialog).toHaveCount(0);
    await openProperty(page, "task0");
    await expect((await fileArea(page)).getByText("unsaved.txt", { exact: true })).toHaveCount(0);
  });

  test("save selected files keeps the selected file and cleans the component", async ({ page, wheel })=>{
    const { dialog, project } = await cleanWithUnsavedFile(page, wheel);
    await dialog.locator("tbody input[type=\"checkbox\"]").first()
      .check();
    await dialog.getByRole("button", { name: "Save selected files" }).click();
    await expect.poll(async ()=>{
      return (await wheel.getWorkflow(project)).descendants.map((e)=>{
        return e.state;
      });
    }).toEqual(["not-started"]);
    //the dialog stays open after saving, to confirm that the other files may be left unsaved
    //(by design; the user guide (Japanese and English) does not describe this dialog yet)
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await openProperty(page, "task0");
    await expect((await fileArea(page)).getByText("unsaved.txt", { exact: true })).toBeVisible();
  });

  test("cancel keeps the file and does not clean", async ({ page, wheel })=>{
    const { dialog, project } = await cleanWithUnsavedFile(page, wheel);
    await dialog.getByRole("button", { name: "cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await wheel.getWorkflow(project)).descendants.map((e)=>{
      return e.state;
    })).toEqual(["finished"]);
    await openProperty(page, "task0");
    await expect((await fileArea(page)).getByText("unsaved.txt", { exact: true })).toBeVisible();
  });
});

test("cleaning a component while its panel is open brings the saved values back", async ({ page, wheel })=>{
  const project = await wheel.createProject("clean");
  await openProject(page, project.path);
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  const description = page.locator("[data-cy=\"component_property-description-textarea\"] textarea").first();
  await description.fill("saved description");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho done\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await closeProperty(page);
  await saveAndRun(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 60000 });

  await openProperty(page, "task0");
  await expect(description).toHaveValue("saved description");
  await description.fill("edited, but not saved");
  //clean from the graph without closing the panel
  await component(page, "task0").locator("[data-cy=\"text-title\"]", { hasText: /^\s*task0\s*$/ })
    .click({ button: "right" });
  await page.locator("svg#component-graph-svg g > text", { hasText: /^\s*clean\s*$/ }).click();
  //the dialog is shown only if there are unsaved files
  const discard = page.getByRole("button", { name: "discard all changes" });
  await expect.poll(async ()=>{
    if (await discard.isVisible()) {
      await discard.click();
    }
    return (await wheel.getWorkflow(project)).descendants.map((e)=>{
      return e.state;
    });
  }).toEqual(["not-started"]);
  await expect(description).toHaveValue("saved description");
});

test("a page which does not exist is answered with 404", async ({ request })=>{
  const res = await request.get("./no_such_page");
  expect(res.status()).toBe(404);
});
