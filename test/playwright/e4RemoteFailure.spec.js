import { randomUUID } from "node:crypto";
import { test, expect, openProject } from "./fixtures.js";
import { dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, projectState, saveAndRun } from "./workflowScreen.js";

//E4 (documentMD/design/testing.md): a remote host which can not be connected (wrong port) fails the connection check, the
//run of a task on it stops, and the run finishes after the setting is fixed. The checks of the
//disposable keys come after the change of this year.

const password = "passw0rd";

/**
 * answer the password dialogs of the remote host if they are shown
 * @param {object} page - Playwright page
 * @param {number} timeout - time to wait for the dialog
 */
async function answerPasswordIfAsked(page, timeout) {
  const dialogs = page.locator(".v-overlay__content").filter({ has: page.locator("input[type=\"password\"]") });
  try {
    await expect(dialogs.first()).toBeVisible({ timeout });
  } catch {
    return;
  }
  for (const dialog of await dialogs.all()) {
    await dialog.locator("input[type=\"password\"]").fill(password);
    await dialog.getByRole("button", { name: "ok" }).dispatchEvent("click");
  }
  await expect(dialogs).toHaveCount(0);
}

/**
 * open the remote host settings from the workflow screen
 * @param {object} page - Playwright page
 */
async function openHostManager(page) {
  await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
  await page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
  await expect(page.locator("[data-cy=\"workflow-remote_host_management-title\"]")).toBeVisible();
}

//labels of the hosts made by the test; removed after the test, also when it timed out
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

//the connection check and the run each take about 110 seconds until the failure is shown (WHEEL
//retries the connection; the handshake timeout of the host does not shorten it)
test("E4 remote host which can not be connected", async ({ page, wheel })=>{
  test.setTimeout(300000);
  const label = `E4host_${randomUUID().slice(0, 8)}`;
  hostLabels.push(label);
  const project = await wheel.createProject("E4");
  await openProject(page, project.path);
  //1. register the host with a wrong port and check the connection
  await openHostManager(page);
  await page.locator("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
  await page.locator("[data-cy=\"add_new_host-label-text_field\"] input").fill(label);
  await page.locator("[data-cy=\"add_new_host-hostname-text_field\"] input").fill("wheel_release_test_server");
  await page.locator("[data-cy=\"add_new_host-port_number_label-text_field\"] input").fill("2222");
  await page.locator("[data-cy=\"add_new_host-user_id-text_field\"] input").fill("testuser");
  await page.locator("[data-cy=\"add_new_host-work_dir_label-text_field\"] input").fill("/home/testuser");
  await page.locator("[data-cy=\"add_new_host-ok-btn\"]").click();
  const hostRow = page.locator("[data-cy=\"remotehost-items-data_table\"] tbody tr").filter({ hasText: label });
  await expect(hostRow).toHaveCount(1);
  await hostRow.locator("[data-cy=\"remotehost-test-btn\"]").click();
  await answerPasswordIfAsked(page, 10000);
  await expect(hostRow.locator("[data-cy=\"remotehost-test-btn\"]")).toContainText("failed", { timeout: 120000 });
  await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();

  //2. a task on the host stops at the connection
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\necho remote\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await selectValue(page, "component_property-host-select", label);
  await closeProperty(page);
  await saveAndRun(page);
  await answerPasswordIfAsked(page, 10000);
  //the run stops before it starts, and the user is told that the ssh connection failed
  await expect(page.locator(".v-snackbar__content")).toContainText("ssh connection failed", { timeout: 180000 });
  await expect(projectState(page)).toContainText("not-started");
  await page.locator(".v-snackbar").getByRole("button", { name: "Close" })
    .click();

  //3. fix the port and run again
  await openHostManager(page);
  await hostRow.locator("[data-cy=\"action_row-edit-btn\"]").click();
  await page.locator("[data-cy=\"add_new_host-port_number_label-text_field\"] input").fill("22");
  await page.locator("[data-cy=\"add_new_host-ok-btn\"]").click();
  await hostRow.locator("[data-cy=\"remotehost-test-btn\"]").click();
  await answerPasswordIfAsked(page, 30000);
  await expect(hostRow.locator("[data-cy=\"remotehost-test-btn\"]")).toContainText("OK", { timeout: 60000 });
  await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();
  await saveAndRun(page);
  await answerPasswordIfAsked(page, 30000);
  await expect(projectState(page)).toContainText("finished", { timeout: 180000 });
});
