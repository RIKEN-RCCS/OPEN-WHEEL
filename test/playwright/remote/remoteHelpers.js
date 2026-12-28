import { expect } from "../fixtures.js";

//helpers of the tests on real remote environments (Gfarm, HPCI-SS, Fugaku). The settings are read
//from the environment variables described in remote-e2e.env.example.

export const env = {
  csgwHostname: process.env.WHEEL_GFARM_CSGW_HOSTNAME,
  csgwUsername: process.env.WHEEL_GFARM_CSGW_USERNAME,
  csgwPort: process.env.WHEEL_GFARM_CSGW_PORT || "22",
  jwtUsername: process.env.WHEEL_GFARM_JWT_USERNAME,
  jwtURL: process.env.WHEEL_GFARM_JWT_URL || "",
  storageRoot: process.env.WHEEL_GFARM_STORAGE_ROOT,
  remoteLabel: process.env.WHEEL_REMOTE_LABEL,
  remoteHostname: process.env.WHEEL_REMOTE_HOSTNAME,
  remoteUsername: process.env.WHEEL_REMOTE_USERNAME,
  remotePort: process.env.WHEEL_REMOTE_PORT || "22",
  remoteWorkdir: process.env.WHEEL_REMOTE_WORKDIR || "",
  remoteQueue: process.env.WHEEL_REMOTE_QUEUE || "",
  remoteSubmitOption: process.env.WHEEL_REMOTE_SUBMIT_OPTION || "",
  remotePassword: process.env.WHEEL_REMOTE_PASSWORD || "",
  jwtPassphrase: process.env.WHEEL_GFARM_JWT_PASSPHRASE || ""
};

//label of the CSGW host registered by the tests
export const csgwLabel = "CSGW";

/**
 * check that the environment variables are given
 * @param {string[]} keys - keys of env
 */
export function requireEnv(keys) {
  for (const key of keys) {
    expect(env[key], `environment variable for ${key} (see remote-e2e.env.example)`).toBeTruthy();
  }
}

/**
 * answer the password and passphrase dialogs while they are shown. When the answer is not given by
 * the environment variables, wait for the user to answer it by hand (headed run).
 * @param {object} page - Playwright page
 * @param {number} timeout - time to wait for the first dialog
 */
export async function answerPasswordDialogs(page, timeout = 60000) {
  const dialogs = page.locator(".v-overlay__content").filter({ has: page.locator("input[type=\"password\"]") });
  try {
    await expect(dialogs.first()).toBeVisible({ timeout });
  } catch {
    return;
  }
  for (const dialog of await dialogs.all()) {
    const title = await dialog.textContent();
    const answer = title.includes(csgwLabel) ? env.jwtPassphrase : env.remotePassword;
    if (!answer) {
      //answered by the user
      continue;
    }
    await dialog.locator("input[type=\"password\"]").fill(answer);
    await dialog.getByRole("button", { name: "ok" }).dispatchEvent("click");
  }
  await expect(dialogs).toHaveCount(0, { timeout: 300000 });
}

/**
 * open the remote host settings from the workflow screen
 * @param {object} page - Playwright page
 */
export async function openHostManager(page) {
  await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
  await page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
  await expect(page.locator("[data-cy=\"workflow-remote_host_management-title\"]")).toBeVisible();
}

/**
 * register a remote host in the opened remote host settings
 * @param {object} page - Playwright page
 * @param {object} host - settings
 * @param {string} host.label - label
 * @param {string} host.hostname - hostname
 * @param {string} host.port - port
 * @param {string} host.username - user
 * @param {string} [host.workdir] - working directory
 * @param {string} [host.jwtUsername] - user of the JWT server (use Gfarm when given)
 * @param {string} [host.jwtURL] - URL of the JWT server
 * @param {boolean} [host.useBulkjob] - use bulk job
 * @param {boolean} [host.useStepjob] - use step job
 * @param {string} [host.queue] - queue
 */
export async function registerHost(page, host) {
  await page.locator("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
  await expect(page.locator("[data-cy=\"add_new_host-add_new_host-card_title\"]")).toBeVisible();
  await page.locator("[data-cy=\"add_new_host-label-text_field\"] input").fill(host.label);
  await page.locator("[data-cy=\"add_new_host-hostname-text_field\"] input").fill(host.hostname);
  await page.locator("[data-cy=\"add_new_host-port_number_label-text_field\"] input").fill(String(host.port));
  await page.locator("[data-cy=\"add_new_host-user_id-text_field\"] input").fill(host.username);
  if (host.workdir) {
    await page.locator("[data-cy=\"add_new_host-work_dir_label-text_field\"] input").fill(host.workdir);
  }
  if (host.queue) {
    const queues = page.locator("[data-cy=\"add_new_host-available_queues-combobox\"] input");
    await queues.fill(host.queue);
    await queues.press("Enter");
  }
  if (host.useBulkjob) {
    await page.locator("[data-cy=\"add_new_host-use_bulkjob-checkbox\"] input[type=\"checkbox\"]").check();
  }
  if (host.useStepjob) {
    await page.locator("[data-cy=\"add_new_host-use_stepjob-checkbox\"] input[type=\"checkbox\"]").check();
  }
  if (host.jwtUsername) {
    await page.locator("[data-cy=\"add_new_host-use_gfarm-checkbox\"] input[type=\"checkbox\"]").check();
    await page.locator("[data-cy=\"add_new_host-JWT_server_user-text_field\"] input").fill(host.jwtUsername);
    if (host.jwtURL) {
      await page.locator("[data-cy=\"add_new_host-JWT_server_URL-text_field\"] input").fill(host.jwtURL);
    }
  }
  await page.locator("[data-cy=\"add_new_host-ok-btn\"]").click();
  await expect(page.locator("[data-cy=\"remotehost-items-data_table\"] tbody tr").filter({ hasText: host.label })).toHaveCount(1);
}

/**
 * remove the remote hosts with the labels
 * @param {object} wheel - API fixture
 * @param {string[]} labels - labels
 */
export async function removeHosts(wheel, labels) {
  const hosts = await wheel.call("getHostList");
  for (const host of hosts.filter((e)=>{
    return labels.includes(e.name);
  })) {
    await wheel.call("removeHost", host.id);
  }
}

/**
 * import a project archive on the home screen and open it
 * @param {object} page - Playwright page
 * @param {string} archive - path of the archive
 * @param {string} projectName - name of the project in the archive
 */
export async function importAndOpen(page, archive, projectName) {
  await page.goto("./home");
  await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });
  await page.locator("[data-cy=\"home-import-btn\"]").click();
  await page.locator("[data-cy=\"import_dialog-file_browser\"]").getByText("./", { exact: true })
    .first()
    .click();
  await page.locator("[data-cy=\"import_dialog-upload_file-input\"] input").setInputFiles(archive);
  await page.locator("[data-cy=\"import_dialog-ok-btn\"]").click();
  await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
  const row = page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr")
    .filter({ has: page.locator("[data-cy=\"home-project_name-btn\"]", { hasText: new RegExp(`^\\s*${projectName}\\s*$`) }) });
  await expect(row).toHaveCount(1, { timeout: 30000 });
  await row.locator("input[type=\"checkbox\"]").check();
  await page.locator("[data-cy=\"home-open-btn\"]").click();
  await page.waitForURL(/\/workflow/);
  await page.locator("[data-cy=\"versatile_dialog_IMPORTED_PROJECT_WARNING-ok-btn\"]").click();
}

/**
 * remove the projects with the names
 * @param {object} wheel - API fixture
 * @param {string[]} names - project names
 */
export async function removeProjects(wheel, names) {
  const list = await wheel.call("getProjectList");
  const ids = list.filter((e)=>{
    return names.includes(e.name);
  }).map((e)=>{
    return e.id;
  });
  if (ids.length > 0) {
    await wheel.call("removeProjects", ids);
  }
}
