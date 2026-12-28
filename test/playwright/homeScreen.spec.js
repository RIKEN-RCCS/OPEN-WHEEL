import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures.js";

//operations of the home screen which the scenarios do not use: the remote host settings opened from
//the navigation drawer of the home screen, and NEW in a directory chosen in the dialog.
//The old E2E did them in home.cy.js and remotehost.cy.js.

/**
 * open the home screen and wait for the project list
 * @param {object} page - Playwright page
 */
async function goHome(page) {
  await page.goto("./home");
  await expect(page.locator("[data-cy=\"home-project_list-data_table\"]")).toContainText("Items per page", { timeout: 20000 });
}

test("remote host settings from the home screen: cancel a new setting and remove a host", async ({ page, wheel })=>{
  const label = `home_${randomUUID().slice(0, 8)}`;
  try {
    await wheel.call("addHost", { name: label, host: "wheel_release_test_server", port: 22, user: "testuser" });
    await goHome(page);
    await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
    const drawer = page.locator(".v-navigation-drawer");
    await expect(drawer).toBeVisible();
    await page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]").click();
    const table = page.locator("[data-cy=\"remotehost-items-data_table\"]");
    await expect(table).toContainText(label);

    //a new setting is canceled
    await page.locator("[data-cy=\"remotehost-new_remote_host_setting-btn\"]").click();
    await page.locator("[data-cy=\"add_new_host-label-text_field\"] input").fill("canceled");
    await page.locator("[data-cy=\"add_new_host-cancel-btn\"]").click();
    await expect(page.locator("[data-cy=\"add_new_host-label-text_field\"]")).toHaveCount(0);
    await expect(table).not.toContainText("canceled");

    //a host is removed after the confirmation
    await table.locator("tbody tr", { hasText: label }).locator("[data-cy=\"action_row-delete-btn\"]")
      .click();
    await page.locator("[data-cy=\"buttons-remove-btn\"]").click();
    await expect(table).not.toContainText(label);
    await page.locator("[data-cy=\"home-remote_host_close-btn\"]").click();
    await expect(table).toHaveCount(0);

    //the drawer is closed by clicking outside of it
    await page.locator("[data-cy=\"tool_bar-navi-icon\"]").click();
    await expect(page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]")).toBeInViewport();
    await page.mouse.click(800, 500);
    await expect(page.locator("[data-cy=\"navigation-manage_remote_host-btn\"]")).not.toBeInViewport();
  } finally {
    const hosts = await wheel.call("getHostList");
    for (const host of hosts.filter((e)=>{
      return e.name === label;
    })) {
      await wheel.call("removeHost", host.id);
    }
  }
});

test("NEW creates the project in the directory chosen in the dialog", async ({ page, wheel })=>{
  const dirName = `dir_${randomUUID().slice(0, 8)}`;
  const newName = `new_${randomUUID().slice(0, 8)}`;
  await wheel.call("createNewDir", "/root", `/root/${dirName}`);

  try {
    await goHome(page);
    await page.locator("[data-cy=\"home-new-btn\"]").click();
    await page.locator("[data-cy=\"home-file_browser-file_browser\"]").getByText(dirName, { exact: true })
      .click();
    await page.locator("[data-cy=\"home-project_name-text_field\"] input").fill(newName);
    await page.locator("[data-cy=\"buttons-create-btn\"]").click();
    const row = page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr", { hasText: newName });
    await expect(row.locator("[data-cy=\"home-path-span\"]")).toHaveText(`/root/${dirName}/${newName}.wheel`);
  } finally {
    const list = await wheel.call("getProjectList");
    const ids = list.filter((e)=>{
      return e.name === newName;
    }).map((e)=>{
      return e.id;
    });
    if (ids.length > 0) {
      await wheel.call("removeProjects", ids);
    }
    await wheel.call("removeFile", "/root", `/root/${dirName}`);
  }
});
