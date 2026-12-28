import { test, expect, openProject } from "../fixtures.js";
import { dropComponent, openProperty, closeProperty, setName, selectValue, expandPanel, addInOutFile, connect, connectFile, projectState } from "../workflowScreen.js";
import { env, csgwLabel, requireEnv, answerPasswordDialogs, openHostManager, registerHost, removeHosts } from "./remoteHelpers.js";

//Gfarm attribute viewer on a real Gfarm environment (Playwright version of
//test/cypress/e2e/gfarm/gfarmWorkflow.cy.js): a local task, a job on the remote host, and HPCI-SS and
//HPCI-SS-tar components which upload the result to Gfarm; the attribute viewer shows where the file
//came from. The old test used the "storage" type and a "use tar" switch which does not exist; this
//version uses the hpciss and hpcisstar components.
//
//Saved with skip because the real environment is not available now (Fugaku is stopped, 2026-12).
//To run: remove ".skip", fill in remote-e2e.env (see remote-e2e.env.example), start WHEEL
//(npm run test:pw:start), and in test/:
//npx dotenv -e playwright/remote/remote-e2e.env -- npx playwright test playwright/remote/gfarmWorkflow.spec.js --headed
//This file has not been run against the real environment yet.

const taskName = "localTask";
const jobName = "remoteJob";
const hpcissName = "gfarmStorage";
const hpcisstarName = "gfarmStorageTar";
const taskOutput = "output.txt";
const jobOutput = "result.txt";

/**
 * write a javascript expression as the script of the opened task
 * @param {object} page - Playwright page
 * @param {string} code - javascript
 */
async function setJavascript(page, code) {
  await page.locator("[data-cy=\"component_property-task_use_javascript-switch\"] input").click();
  await page.locator("[data-cy=\"component_property-task_use_javascript-textarea\"] textarea:not([readonly])").fill(code);
}

/**
 * make a storage component on Gfarm
 * @param {object} page - Playwright page
 * @param {string} type - hpciss or hpcisstar
 * @param {{x: number, y: number}} position - position
 * @param {string} name - name
 * @param {string} storagePath - path on Gfarm
 */
async function createStorage(page, type, position, name, storagePath) {
  await dropComponent(page, type, position, `${type}0`);
  await openProperty(page, `${type}0`);
  await setName(page, name);
  await closeProperty(page);
  await openProperty(page, name);
  await page.locator("[data-cy=\"component_property-directory_path-text_field\"] input").fill(storagePath);
  await selectValue(page, "component_property-host-select", csgwLabel);
  await addInOutFile(page, "input", jobOutput);
  await closeProperty(page);
}

/**
 * check the attribute viewer of the opened dialog
 * @param {object} page - Playwright page
 */
async function checkAttributeTree(page) {
  const viewer = page.locator("[data-cy=\"gfarm_attribute_viewer-dialog\"]");
  await expect(viewer).toBeVisible({ timeout: 30000 });
  const tree = page.locator("[data-cy=\"gfarm_attribute_viewer-tree\"]");
  for (const name of [taskName, jobName, hpcissName, hpcisstarName]) {
    await expect(tree.getByText(name)).toBeVisible();
  }
}

test.describe.skip("Gfarm attribute viewer", ()=>{
  test.afterEach(async ({ wheel })=>{
    await removeHosts(wheel, [csgwLabel, env.remoteLabel]);
  });

  test("should run the workflow, upload to Gfarm, and show the attributes", async ({ page, wheel })=>{
    test.setTimeout(1800000);
    requireEnv(["csgwHostname", "csgwUsername", "jwtUsername", "storageRoot", "remoteLabel", "remoteHostname", "remoteUsername"]);
    const project = await wheel.createProject("gfarm");
    await openProject(page, project.path);

    //remote hosts: CSGW (Gfarm) and the HPC host
    await openHostManager(page);
    await registerHost(page, { label: csgwLabel, hostname: env.csgwHostname, port: env.csgwPort, username: env.csgwUsername, jwtUsername: env.jwtUsername, jwtURL: env.jwtURL });
    await registerHost(page, { label: env.remoteLabel, hostname: env.remoteHostname, port: env.remotePort, username: env.remoteUsername, workdir: env.remoteWorkdir, queue: env.remoteQueue });
    await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();

    //1. local task which makes output.txt
    await dropComponent(page, "task", { x: 400, y: 120 }, "task0");
    await openProperty(page, "task0");
    await setName(page, taskName);
    await closeProperty(page);
    await openProperty(page, taskName);
    await setJavascript(page, `require('fs').writeFileSync('${taskOutput}', 'hello from local task');`);
    await addInOutFile(page, "output", taskOutput);
    await closeProperty(page);

    //2. job on the remote host which reads output.txt and makes result.txt
    await dropComponent(page, "task", { x: 400, y: 380 }, "task0");
    await openProperty(page, "task0");
    await setName(page, jobName);
    await closeProperty(page);
    await openProperty(page, jobName);
    await selectValue(page, "component_property-host-select", env.remoteLabel);
    await page.getByLabel("use job scheduler").check();
    if (env.remoteQueue) {
      await selectValue(page, "component_property-queue-select", env.remoteQueue);
    }
    if (env.remoteSubmitOption) {
      await page.locator("[data-cy=\"component_property-submit_option-text_field\"] input").fill(env.remoteSubmitOption);
    }
    await setJavascript(page, `const fs=require('fs');const data=fs.readFileSync('${taskOutput}','utf8');fs.writeFileSync('${jobOutput}','remote processed: '+data);`);
    await addInOutFile(page, "input", taskOutput);
    await addInOutFile(page, "output", jobOutput);
    await closeProperty(page);

    //3, 4. HPCI-SS and HPCI-SS-tar on Gfarm
    await createStorage(page, "hpciss", { x: 800, y: 120 }, hpcissName, `${env.storageRoot}/hpciss`);
    await createStorage(page, "hpcisstar", { x: 800, y: 480 }, hpcisstarName, `${env.storageRoot}/hpcisstar`);

    //5-7. links
    await connect(page, taskName, jobName);
    await connectFile(page, taskName, 0, jobName, 0);
    await connect(page, jobName, hpcissName);
    await connectFile(page, jobName, 0, hpcissName, 0);
    await connect(page, jobName, hpcisstarName);
    await connectFile(page, jobName, 0, hpcisstarName, 0);

    //8. run
    await page.locator("[data-cy=\"workflow-save-text\"]").click();
    await page.locator("[data-cy=\"workflow-play-btn\"]").click();
    await answerPasswordDialogs(page);
    await expect(projectState(page)).toContainText(/finished|failed/, { timeout: 1200000 });
    await expect(projectState(page)).toContainText("finished");

    //9. the attributes of result.txt on HPCI-SS
    await openProperty(page, hpcissName);
    await expandPanel(page, "component_property-files-panel_title");
    await page.locator("[data-cy=\"remote_file_browser-request_remote_connection-btn\"]").click();
    await answerPasswordDialogs(page, 10000);
    const tree = page.locator("[data-cy=\"remote_file_browser-treeview\"]");
    await tree.getByText(jobOutput, { exact: true }).click({ timeout: 60000 });
    await page.locator("[data-cy=\"remote_file_browser-inspect_attributes-btn\"]").click();
    await checkAttributeTree(page);
    await page.locator("[data-cy=\"gfarm_attribute_viewer-tree\"]").getByText(jobName)
      .click();
    const detail = page.locator("[data-cy=\"gfarm_attribute_viewer-detail\"]");
    await expect(detail).toContainText(jobName);
    await expect(detail).toContainText(env.remoteHostname);
    await page.locator("[data-cy=\"gfarm_attribute_viewer-close-btn\"]").click();
    await expect(page.locator("[data-cy=\"gfarm_attribute_viewer-dialog\"]")).toHaveCount(0);
    //remove the test files on Gfarm
    await page.locator("[data-cy=\"remote_file_browser-remove_storage_directory-btn\"]").click();
    await page.locator("[data-cy=\"versatile_dialog_remove_remote_storage_directory-ok-btn\"]").click();
    await closeProperty(page);

    //10. the attributes of the tar archive on HPCI-SS-tar
    await openProperty(page, hpcisstarName);
    await expandPanel(page, "component_property-files-panel_title");
    await page.locator("[data-cy=\"gfarm_tar_browser-request_remote_connection-btn\"]").click();
    await answerPasswordDialogs(page, 10000);
    await expect(page.locator("[data-cy=\"gfarm_tar_browser-file-table\"]")).toBeVisible({ timeout: 60000 });
    await page.locator("[data-cy=\"gfarm_tar_browser-inspect_attributes-btn\"]").click();
    await checkAttributeTree(page);
    await page.locator("[data-cy=\"gfarm_attribute_viewer-close-btn\"]").click();
    //remove the test files on Gfarm
    await page.locator("[data-cy=\"gfarm_tar_browser-remove_storage_directory-btn\"]").click();
    await page.locator("[data-cy=\"versatile_dialog_remove_hpciss_tar_archive-ok-btn\"]").click();
    await closeProperty(page);
  });
});
