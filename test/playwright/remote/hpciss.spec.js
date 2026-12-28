import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "../fixtures.js";
import { openProperty, closeProperty, expandPanel, projectState } from "../workflowScreen.js";
import { env, csgwLabel, requireEnv, answerPasswordDialogs, openHostManager, registerHost, removeHosts, importAndOpen, removeProjects } from "./remoteHelpers.js";

//HPCI-SS and HPCI-SS-tar on a real Gfarm environment (Playwright version of
//test/cypress/e2e/gfarm/hpciss.cy.js). The project in fixtures/hpcissE2Etest.tgz copies files to the
//hpciss and hpcisstar components.
//
//Saved with skip because the real environment is not available now (Fugaku is stopped, 2026-12).
//To run: remove ".skip", fill in remote-e2e.env (see remote-e2e.env.example), start WHEEL
//(npm run test:pw:start), and in test/:
//npx dotenv -e playwright/remote/remote-e2e.env -- npx playwright test playwright/remote/hpciss.spec.js --headed
//This file has not been run against the real environment yet.

const archive = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/hpcissE2Etest.tgz");
const projectName = "WHEEL_HPCISS_TEST_PROJECT";

for (const [component, browser, removeDialog, expectedFiles] of [
  ["hpciss", "remote_file_browser", "remove_remote_storage_directory", ["file1", "file2", "dir", "run.sh"]],
  ["hpcisstar", "gfarm_tar_browser", "remove_hpciss_tar_archive", ["file1", "file2", "dir/file_in_dir", "run.sh"]]
]) {
  test.describe.skip(`copy files to ${component === "hpciss" ? "HPCI-SS" : "HPCI-SS-tar"}`, ()=>{
    test.afterEach(async ({ wheel })=>{
      await removeProjects(wheel, [projectName]);
      await removeHosts(wheel, [csgwLabel]);
    });

    test(`should copy files to ${component}`, async ({ page })=>{
      test.setTimeout(900000);
      requireEnv(["csgwHostname", "csgwUsername", "jwtUsername", "storageRoot"]);
      const storageRoot = `${env.storageRoot}/WHEEL_E2E_HPCISS_TEST`;

      await importAndOpen(page, archive, projectName);
      await openHostManager(page);
      await registerHost(page, { label: csgwLabel, hostname: env.csgwHostname, port: env.csgwPort, username: env.csgwUsername, jwtUsername: env.jwtUsername, jwtURL: env.jwtURL });
      await page.locator("[data-cy=\"workflow-remote_host_close-btn\"]").click();

      //the storage on Gfarm, and enable the component (it is disabled in the archive)
      await openProperty(page, component);
      await page.locator("[data-cy=\"component_property-directory_path-text_field\"] input").fill(storageRoot);
      await page.locator("[data-cy=\"component_property-disable-switch\"] input").click();
      await closeProperty(page);

      await page.locator("[data-cy=\"workflow-play-btn\"]").click();
      await answerPasswordDialogs(page);
      await expect(projectState(page)).toContainText(/finished|failed/, { timeout: 600000 });
      await expect(projectState(page)).toContainText("finished");

      //the files are on Gfarm
      await openProperty(page, component);
      await expandPanel(page, "component_property-files-panel_title");
      await page.locator(`[data-cy="${browser}-request_remote_connection-btn"]`).click();
      await answerPasswordDialogs(page, 10000);
      const list = page.locator(component === "hpciss" ? "[data-cy=\"remote_file_browser-treeview\"]" : "[data-cy=\"gfarm_tar_browser-file-table\"]");
      for (const name of expectedFiles) {
        await expect(list.getByText(name, { exact: true })).toBeVisible({ timeout: 60000 });
      }

      //remove the test files on Gfarm
      await page.locator(`[data-cy="${browser}-remove_storage_directory-btn"]`).click();
      await page.locator(`[data-cy="versatile_dialog_${removeDialog}-ok-btn"]`).click();
      await closeProperty(page);
    });
  });
}
