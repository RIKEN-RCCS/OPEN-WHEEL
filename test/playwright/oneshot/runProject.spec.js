import { test, expect } from "../fixtures.js";
import { projectState } from "../workflowScreen.js";

//One-shot E2E that imports an arbitrary project archive, runs it, and checks the final state of the
//project. It is the template of the reproduction test when a user reports a failure with a project
//(Playwright version of test/cypress/oneshot/runProject.cy.js).
//
//It is saved with skip, so it does not run in the normal E2E. To use it:
//1. change "test.describe.skip" below to "test.describe"
//2. start the WHEEL container (npm run test:pw:start), and run in test/:
//PROJECT_ARCHIVE=/path/to/project.tgz PROJECT_NAME=name_in_archive \
//npx playwright test playwright/oneshot/runProject.spec.js
//3. put "test.describe.skip" back before committing
//
//env:
//PROJECT_ARCHIVE  path of the archive to be imported (required)
//PROJECT_NAME     name of the project in the archive (required; used to find it in the list)
//EXPECT_STATUS    state of the project expected after the run (default: finished)
//RUN_TIMEOUT      time to wait for the end of the run [ms] (default: 120000)
//KEEP_PROJECT     "true" keeps the imported project after the test (for investigation)

const archive = process.env.PROJECT_ARCHIVE;
const projectName = process.env.PROJECT_NAME;
const expectStatus = process.env.EXPECT_STATUS || "finished";
const runTimeout = Number(process.env.RUN_TIMEOUT) || 120000;
const keepProject = process.env.KEEP_PROJECT === "true";

/**
 * row of the project in the project list
 * @param {object} page - Playwright page
 * @returns {object} - locator
 */
function row(page) {
  return page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr")
    .filter({ has: page.locator("[data-cy=\"home-project_name-btn\"]", { hasText: new RegExp(`^\\s*${projectName}\\s*$`) }) });
}

test.describe.skip("run arbitrary project", ()=>{
  test.afterEach(async ({ wheel })=>{
    if (keepProject) {
      return;
    }
    const list = await wheel.call("getProjectList");
    const ids = list.filter((e)=>{
      return e.name === projectName;
    }).map((e)=>{
      return e.id;
    });
    if (ids.length > 0) {
      await wheel.call("removeProjects", ids);
    }
  });

  test("import the project, run it and check its final state", async ({ page })=>{
    test.setTimeout(runTimeout + 120000);
    expect(archive, "env PROJECT_ARCHIVE").toBeTruthy();
    expect(projectName, "env PROJECT_NAME").toBeTruthy();

    //import
    await page.goto("./home");
    await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });
    await page.locator("[data-cy=\"home-import-btn\"]").click();
    await page.locator("[data-cy=\"import_dialog-file_browser\"]").getByText("./", { exact: true })
      .first()
      .click();
    await page.locator("[data-cy=\"import_dialog-upload_file-input\"] input").setInputFiles(archive);
    await page.locator("[data-cy=\"import_dialog-ok-btn\"]").click();
    await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
    //the host map dialog is shown only when the archive uses hosts other than localhost;
    //they are mapped to localhost here (change it for the case to be reproduced)
    const hostmap = page.locator("[data-cy=\"hostmap_dialog-dialog\"]");
    try {
      await expect(hostmap).toBeVisible({ timeout: 5000 });
      const inputs = hostmap.locator("input");
      const count = await inputs.count();
      for (let i = 1; i < count; i += 2) {
        await inputs.nth(i).fill("localhost");
      }
      await page.locator("[data-cy=\"versatile_dialog_Hostmapping-ok-btn\"]").click();
    } catch {
      //no host map dialog
    }
    await expect(row(page)).toHaveCount(1, { timeout: 30000 });

    //open and run
    await row(page).locator("input[type=\"checkbox\"]")
      .check();
    await page.locator("[data-cy=\"home-open-btn\"]").click();
    await page.waitForURL(/\/workflow/);
    await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
    await page.locator("[data-cy=\"workflow-play-btn\"]").click();
    await expect(projectState(page)).toContainText(expectStatus, { timeout: runTimeout });
  });
});
