import { test, expect, openProject } from "../fixtures.js";
import { component, dropComponent, openProperty, closeProperty, setName, createFileWithContent, selectValue, expandPanel, addListItem, connect, projectState } from "../workflowScreen.js";
import { env, requireEnv, answerPasswordDialogs, openHostManager, registerHost, removeHosts } from "./remoteHelpers.js";

//Bulk job and step job on the job scheduler of Fugaku (Playwright version of
//test/cypress/e2e/tutorial/tutorialAdvancedJobScheduler.cy.js, sections 7 and 8 of the advanced
//tutorial). The old test checked only the screen with the mock server; this version really submits
//the jobs.
//
//Saved with skip because the real environment is not available now (Fugaku is stopped, 2026-12).
//To run: remove ".skip", fill in remote-e2e.env (see remote-e2e.env.example), start WHEEL
//(npm run test:pw:start), and in test/:
//npx dotenv -e playwright/remote/remote-e2e.env -- npx playwright test playwright/remote/jobScheduler.spec.js --headed
//This file has not been run against the real environment yet.

/**
 * register the HPC host which can use bulk jobs and step jobs
 * @param {object} page - Playwright page
 */
async function registerFugaku(page) {
  await openHostManager(page);
  await registerHost(page, { label: env.remoteLabel, hostname: env.remoteHostname, port: env.remotePort, username: env.remoteUsername, workdir: env.remoteWorkdir, queue: env.remoteQueue, useBulkjob: true, useStepjob: true });
  await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();
}

/**
 * set the queue and the submit option of the opened component
 * @param {object} page - Playwright page
 */
async function setQueue(page) {
  if (env.remoteQueue) {
    await selectValue(page, "component_property-queue-select", env.remoteQueue);
  }
  if (env.remoteSubmitOption) {
    await page.locator("[data-cy=\"component_property-submit_option-text_field\"] input").fill(env.remoteSubmitOption);
  }
}

test.describe.skip("job scheduler of Fugaku", ()=>{
  test.afterEach(async ({ wheel })=>{
    await removeHosts(wheel, [env.remoteLabel]);
  });

  test("7. bulkjobTask runs across a bulk number range", async ({ page, wheel })=>{
    test.setTimeout(1800000);
    requireEnv(["remoteLabel", "remoteHostname", "remoteUsername"]);
    const project = await wheel.createProject("bulkjob");
    await openProject(page, project.path);
    await registerFugaku(page);

    await dropComponent(page, "bulkjobTask", { x: 450, y: 150 }, "bulkjobTask0");
    await openProperty(page, "bulkjobTask0");
    await setName(page, "bjTask0");
    await closeProperty(page);
    await openProperty(page, "bjTask0");
    await selectValue(page, "component_property-host-select", env.remoteLabel);
    await setQueue(page);
    await createFileWithContent(page, "run.sh", "#!/bin/bash\necho ${PJM_BULKNUM} > bulk_${PJM_BULKNUM}.txt\n");
    await selectValue(page, "component_property-script-autocomplete", "run.sh");
    //bulk numbers 0 to 5 without the parameter setting file
    await expandPanel(page, "component_property-bulijob_task-panel_title");
    await page.locator("[data-cy=\"component_property-bulk_number-switch\"] input").uncheck();
    await page.locator("[data-cy=\"component_property-start_bulkjob-text_field\"] input").fill("0");
    await page.locator("[data-cy=\"component_property-end_bulkjob-text_field\"] input").fill("5");
    //bring back the files made by the jobs
    await expandPanel(page, "component_property-remote_file-panel_title");
    await addListItem(page, "component_property-include-list_form", "bulk_*.txt");
    await closeProperty(page);

    await page.locator("[data-cy=\"workflow-save-text\"]").click();
    await page.locator("[data-cy=\"workflow-play-btn\"]").click();
    await answerPasswordDialogs(page);
    await expect(projectState(page)).toContainText(/finished|failed/, { timeout: 1500000 });
    await expect(projectState(page)).toContainText("finished");
  });

  test("8. stepjob runs two dependent stepjobTasks", async ({ page, wheel })=>{
    test.setTimeout(1800000);
    requireEnv(["remoteLabel", "remoteHostname", "remoteUsername"]);
    const project = await wheel.createProject("stepjob");
    await openProject(page, project.path);
    await registerFugaku(page);

    await dropComponent(page, "stepjob", { x: 450, y: 150 }, "stepjob0");
    await openProperty(page, "stepjob0");
    await selectValue(page, "component_property-host-select", env.remoteLabel);
    await setQueue(page);
    await closeProperty(page);
    await component(page, "stepjob0").locator("[data-cy=\"text-title\"]", { hasText: /^\s*stepjob0\s*$/ })
      .dblclick();

    await dropComponent(page, "stepjobTask", { x: 450, y: 120 }, "stepjobTask0");
    await openProperty(page, "stepjobTask0");
    await setName(page, "sjTask0");
    await closeProperty(page);
    await openProperty(page, "sjTask0");
    await createFileWithContent(page, "run0.sh", "#!/bin/bash\nexit 1\n");
    await selectValue(page, "component_property-script-autocomplete", "run0.sh");
    await closeProperty(page);

    //sjTask1 runs when the exit code of sjTask0 is 1
    await dropComponent(page, "stepjobTask", { x: 450, y: 400 }, "stepjobTask0");
    await openProperty(page, "stepjobTask0");
    await setName(page, "sjTask1");
    await closeProperty(page);
    await openProperty(page, "sjTask1");
    await createFileWithContent(page, "run1.sh", "#!/bin/bash\necho step1\n");
    await selectValue(page, "component_property-script-autocomplete", "run1.sh");
    await expandPanel(page, "component_property-stepjob_task-panel_title");
    await page.locator("[data-cy=\"component_property-use_dependency-switch\"] input").click();
    await page.locator("[data-cy=\"component_property-dependency_form-text_field\"] input").fill("sd=ec==1");
    await closeProperty(page);
    await connect(page, "sjTask0", "sjTask1");

    await page.locator("[data-cy=\"workflow-save-text\"]").click();
    await page.locator("[data-cy=\"workflow-play-btn\"]").click();
    await answerPasswordDialogs(page);
    await expect(projectState(page)).toContainText(/finished|failed/, { timeout: 1500000 });
    await expect(projectState(page)).toContainText("finished");
  });
});
