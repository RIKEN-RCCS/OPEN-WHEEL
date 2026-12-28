import { randomUUID } from "node:crypto";
import { test, expect, openProject } from "./fixtures.js";
import { dropComponent, openProperty, closeProperty, createFileWithContent, selectValue, expandPanel, addInOutFile, addListItem, connect, connectFile, projectState, saveAndRun, fileArea } from "./workflowScreen.js";

//S3 (documentMD/design/testing.md): register a remote host from the workflow screen, check the connection, and run tasks
//as jobs of the job scheduler (PBS) on it. The remote host is the test container
//wheel_release_test_server (test/compose.yml). Also replaces job-execute (remote), tutorial-basic
//Part2, remotehost-key-file and remotehost (opened from the workflow screen) of the old Cypress E2E (removed).

const password = "passw0rd";

/**
 * answer the password dialog of the remote host
 * @param {object} page - Playwright page
 */
async function answerPassword(page) {
  const dialogs = page.locator(".v-overlay__content").filter({ has: page.locator("input[type=\"password\"]") });
  await expect(dialogs.first()).toBeVisible({ timeout: 60000 });

  //from the remote host settings on the workflow screen, two password dialogs were opened at the
  //same time (fixed on main), so every dialog that is opened is answered
  for (const dialog of await dialogs.all()) {
    await dialog.locator("input[type=\"password\"]").fill(password);
    await dialog.getByRole("button", { name: "ok" }).dispatchEvent("click");
  }
  await expect(dialogs).toHaveCount(0);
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

test("S3 remote host and job scheduler", async ({ page, wheel })=>{
  test.setTimeout(600000);
  const label = `S3host_${randomUUID().slice(0, 8)}`;
  hostLabels.push(label);
  const project = await wheel.createProject("S3");
  await openProject(page, project.path);

  //1. open the remote host settings from the workflow screen and register a new host
  await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
  await page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
  await expect(page.locator("[data-cy=\"workflow-remote_host_management-title\"]")).toBeVisible();
  await page.locator("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
  await page.locator("[data-cy=\"add_new_host-label-text_field\"] input").fill(label);
  await page.locator("[data-cy=\"add_new_host-hostname-text_field\"] input").fill("wheel_release_test_server");
  await page.locator("[data-cy=\"add_new_host-port_number_label-text_field\"] input").fill("22");
  await page.locator("[data-cy=\"add_new_host-user_id-text_field\"] input").fill("testuser");
  await page.locator("[data-cy=\"add_new_host-work_dir_label-text_field\"] input").fill("/home/testuser");

  //the key file is chosen in the file dialog, and its path is shown
  await page.locator("[data-cy=\"add_new_host-browse_btn\"]").click();
  await page.locator("[data-cy=\"add_new_host-select_private_key_file-card_text\"]").getByText(`${project.name}.wheel`, { exact: true })
    .click();
  await page.locator("[data-cy=\"add_new_host-select_private_key_file_ok-btn\"]").click();
  const keyPath = page.locator("[data-cy=\"add_new_host-private_key_path-text_field\"] input");
  await expect(keyPath).toHaveValue(new RegExp(`${project.name}\\.wheel`));
  //the test server accepts the password, so the key is not used
  await keyPath.fill("");

  await selectValue(page, "add_new_host-job_schedulers-select", "PBSPro");
  const queues = page.locator("[data-cy=\"add_new_host-available_queues-combobox\"] input");
  await queues.fill("workq");
  await queues.press("Enter");
  //check the job state often, so that the test does not wait for the default 60 seconds
  await page.locator("[data-cy=\"add_new_host-advanced_settings-title\"]").click();
  await page.locator("[data-cy=\"add_new_host-status_check-text_field\"] input").fill("5");
  await page.locator("[data-cy=\"add_new_host-ok-btn\"]").click();

  const hostRow = page.locator("[data-cy=\"remotehost-items-data_table\"] tbody tr").filter({ hasText: label });
  await expect(hostRow).toHaveCount(1);

  //connection check
  await hostRow.locator("[data-cy=\"remotehost-test-btn\"]").click();
  await answerPassword(page);
  await expect(hostRow.locator("[data-cy=\"remotehost-test-btn\"]")).toContainText("OK", { timeout: 60000 });
  await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();

  //2. tasks which run as jobs on the host and pass a file
  await dropComponent(page, "task", { x: 450, y: 150 }, "task0");
  await openProperty(page, "task0");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\ncd ${PBS_O_WORKDIR}\nhostname > message.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await selectValue(page, "component_property-host-select", label);
  await page.getByLabel("use job scheduler").check();
  await selectValue(page, "component_property-queue-select", "workq");
  await addInOutFile(page, "output", "message.txt");
  await closeProperty(page);

  await dropComponent(page, "task", { x: 450, y: 450 }, "task1");
  await openProperty(page, "task1");
  await createFileWithContent(page, "run.sh", "#!/bin/bash\ncd ${PBS_O_WORKDIR}\ncat message.txt > received.txt\n");
  await selectValue(page, "component_property-script-autocomplete", "run.sh");
  await selectValue(page, "component_property-host-select", label);
  await page.getByLabel("use job scheduler").check();
  await selectValue(page, "component_property-queue-select", "workq");
  await addInOutFile(page, "input", "message.txt");
  await addInOutFile(page, "output", "received.txt");
  //files to be brought back to localhost after the job
  await expandPanel(page, "component_property-remote_file-panel_title");
  await addListItem(page, "component_property-include-list_form", "received.txt");
  await closeProperty(page);
  await connectFile(page, "task0", 0, "task1", 0);
  await connect(page, "task0", "task1");
  await expect(page.locator("[data-cy=\"cubic-bezier-path\"]")).toHaveCount(2);

  //3. run
  await saveAndRun(page);
  await answerPassword(page);
  await expect(projectState(page)).toContainText("finished", { timeout: 300000 });

  //the result is brought back to localhost and shown in the file area
  await openProperty(page, "task1");
  await expect((await fileArea(page)).getByText("received.txt", { exact: true })).toBeVisible();
  await closeProperty(page);
});
