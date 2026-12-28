import { randomUUID } from "node:crypto";
import path from "node:path";
import { test, expect, openProject } from "./fixtures.js";

//regression tests of the defects of the home screen and the dialogs fixed on main. Ported from the
//Cypress E2E of main.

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
 * open the home screen and wait for the project list
 * @param {object} page - Playwright page
 */
async function goHome(page) {
  await page.goto("./home");
  await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });
}

//labels of the hosts made by the tests; removed after each test, also when it timed out
const hostLabels = [];
test.afterEach(async ({ wheel })=>{
  const hosts = await wheel.call("getHostList");
  for (const host of hosts.filter((e)=>{
    return hostLabels.includes(e.name);
  })) {
    await wheel.call("removeHost", host.id);
  }
  hostLabels.splice(0);
});

test("unchecking a project does not throw in the export dialog", async ({ page, wheel }, testInfo)=>{
  const project = await wheel.createProject("uncheck");
  const errors = [];
  page.on("console", (msg)=>{
    if (msg.type() === "error") {
      errors.push(msg.text());
    }
  });
  page.on("pageerror", (err)=>{
    errors.push(err.message);
  });
  await goHome(page);
  const checkbox = row(page, project.name).locator("input[type=\"checkbox\"]");
  await checkbox.check();
  await checkbox.uncheck();
  await expect(checkbox).not.toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("home-unchecked.png") });
  expect(errors.filter((e)=>{
    return /Cannot read properties of null/.test(e);
  })).toEqual([]);
});

test("NEW with a checked project creates the project in the home directory, not in the checked one", async ({ page, wheel }, testInfo)=>{
  const checked = await wheel.createProject("checked");
  const newName = `new_${randomUUID().slice(0, 8)}`;
  try {
    await goHome(page);
    await row(page, checked.name).locator("input[type=\"checkbox\"]")
      .check();
    await page.locator("[data-cy=\"home-new-btn\"]").click();
    await page.locator("[data-cy=\"home-project_name-text_field\"] input").fill(newName);
    await page.locator("[data-cy=\"buttons-create-btn\"]").click();
    await expect(row(page, newName)).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("home-new_project_with_checked_project.png") });
    await expect(row(page, newName).locator("[data-cy=\"home-path-span\"]")).toHaveText(`/root/${newName}.wheel`);
  } finally {
    //the project made on the screen is not removed by the wheel fixture
    const list = await wheel.call("getProjectList");
    const ids = list.filter((e)=>{
      return e.name === newName;
    }).map((e)=>{
      return e.id;
    });
    if (ids.length > 0) {
      await wheel.call("removeProjects", ids);
    }
  }
});

test("the connection check from the workflow screen opens one password dialog (two were opened)", async ({ page, wheel }, testInfo)=>{
  test.setTimeout(120000);
  const label = `pw_${randomUUID().slice(0, 8)}`;
  hostLabels.push(label);
  const project = await wheel.createProject("password");
  await openProject(page, project.path);

  await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
  await page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
  await page.locator("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
  await page.locator("[data-cy=\"add_new_host-label-text_field\"] input").fill(label);
  await page.locator("[data-cy=\"add_new_host-hostname-text_field\"] input").fill("wheel_release_test_server");
  await page.locator("[data-cy=\"add_new_host-port_number_label-text_field\"] input").fill("22");
  await page.locator("[data-cy=\"add_new_host-user_id-text_field\"] input").fill("testuser");
  await page.locator("[data-cy=\"add_new_host-ok-btn\"]").click();
  const hostRow = page.locator("[data-cy=\"remotehost-items-data_table\"] tbody tr").filter({ hasText: label });
  await hostRow.locator("[data-cy=\"remotehost-test-btn\"]").click();

  const dialogs = page.locator(".v-overlay__content").filter({ has: page.locator("input[type=\"password\"]") });
  await expect(dialogs.first()).toBeVisible({ timeout: 60000 });
  //wait for a second dialog, if any
  await page.waitForTimeout(3000);
  await page.screenshot({ path: testInfo.outputPath("remotehost-connection_check-password_dialog.png") });
  const count = await dialogs.count();
  //answer the dialogs so that the connection check ends
  for (const dialog of await dialogs.all()) {
    await dialog.locator("input[type=\"password\"]").fill("passw0rd");
    await dialog.getByRole("button", { name: "ok" }).dispatchEvent("click");
  }
  expect(count).toBe(1);
  await expect(hostRow.locator("[data-cy=\"remotehost-test-btn\"]")).toContainText("OK", { timeout: 60000 });
});

test("the rewind dialog shows the path of the root workflow (it was blank)", async ({ page }, testInfo)=>{
  await goHome(page);
  await page.locator("[data-cy=\"home-import-btn\"]").click();
  await page.locator("[data-cy=\"import_dialog-file_browser\"]").getByText("./", { exact: true })
    .first()
    .click();
  await page.locator("[data-cy=\"import_dialog-upload_file-input\"] input").setInputFiles(path.resolve(import.meta.dirname, "fixtures/importFinishedProjectE2Etest.tgz"));
  await page.locator("[data-cy=\"import_dialog-ok-btn\"]").click();
  await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();

  const rewindDialog = page.locator(".v-overlay__content").filter({ hasText: "change project/component status" });
  await expect(rewindDialog.getByRole("cell", { name: "task0" })).toBeVisible({ timeout: 30000 });
  await page.screenshot({ path: testInfo.outputPath("import-rewind_state_dialog.png") });
  const paths = (await rewindDialog.locator("tbody tr td:first-child").allTextContents()).map((e)=>{
    return e.trim();
  });
  //the order of the components depends on the server
  expect(paths.toSorted()).toEqual(["./", "project", "task0"]);
  //cancel the import
  await page.locator("[data-cy=\"versatile_dialog_change_project/component_status-cancel-btn\"]").click();
  await expect(rewindDialog).toHaveCount(0);
});
