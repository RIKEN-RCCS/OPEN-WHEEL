/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
/*global window*/
//T3: dialogs in a real browser. Ported from the Cypress E2E of main which checked the fixes of the
//Vue warnings (missing icons, broken layout, settings not shown again). The dialogs are teleported out of the story root, so the
//tests query the page. Every test also fails on a Vue warning (fixtures.js).
import { test, expect } from "./fixtures.js";

test("the ok and cancel buttons of the import dialog have icons", async ({ mount, page }, testInfo)=>{
  await mount("dialogs/ImportDialog");
  await expect(page.locator("[data-cy=\"import_dialog-ok-btn\"] .mdi-check")).toBeVisible();
  await expect(page.locator("[data-cy=\"import_dialog-cancel-btn\"] .mdi-close")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("import_dialog-buttons.png") });
});

test("the OK button of the dialog to add a remote host has an icon", async ({ mount, page }, testInfo)=>{
  await mount("dialogs/AddNewHostDialog");
  const ok = page.locator("[data-cy=\"add_new_host-ok-btn\"]");
  await ok.scrollIntoViewIfNeeded();
  await expect(ok.locator(".mdi-check")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("add_new_host-buttons.png") });
});

test("the message of the rewind dialog is not cut off and the table is aligned with it", async ({ mount, page }, testInfo)=>{
  await mount("dialogs/RewindStateDialog");
  const message = page.getByText("are you sure you want to change project/component state and read-only mode");
  await expect(message).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("rewind_state_dialog.png") });
  const layout = await message.evaluate((element)=>{
    const style = window.getComputedStyle(element);
    const table = element.closest(".v-card-text").querySelector(".v-table");
    return {
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      textLeft: element.getBoundingClientRect().left + parseFloat(style.paddingLeft),
      tableLeft: table.getBoundingClientRect().left
    };
  });
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
  expect(Math.abs(layout.tableLeft - layout.textLeft)).toBeLessThanOrEqual(2);
  const paths = await page.locator(".v-table tbody tr td:first-child").allTextContents();
  expect(paths.map((e)=>{
    return e.trim();
  })).toEqual(["project", "./", "task0"]);
});

test("the webhook setting is shown when the dialog is opened again", async ({ mount, page }, testInfo)=>{
  const URL = "http://localhost:9999/wheel-ct-webhook";
  await mount("dialogs/WebhookSettingDialog");
  await page.getByTestId("open").click();
  const urlField = page.locator(".v-dialog").getByRole("textbox", { name: "URL" });
  await urlField.fill(URL);
  await page.screenshot({ path: testInfo.outputPath("webhook_setting_dialog.png") });
  await page.locator("[data-cy=\"versatile_dialog_webhook_setting-ok-btn\"]").click();
  await expect(page.locator(".v-dialog")).toHaveCount(0);
  expect(await page.evaluate(()=>{
    return window.sioRequests.map((e)=>{
      return e[0];
    });
  })).toContain("updateWebhook");

  await page.getByTestId("open").click();
  await expect(page.locator(".v-dialog").getByRole("textbox", { name: "URL" })).toHaveValue(URL);
});

test("an environment variable is shown when the dialog is opened again", async ({ mount, page }, testInfo)=>{
  await mount("dialogs/EnvSettingDialog");
  await page.getByTestId("open").click();
  const dialog = page.locator(".v-dialog");
  await dialog.getByLabel("name", { exact: true }).fill("WHEEL_CT_ENV");
  await dialog.getByLabel("value", { exact: true }).fill("ct_value");
  await dialog.locator(".mdi-plus").click();
  await page.screenshot({ path: testInfo.outputPath("env_setting_dialog.png") });
  await page.locator("[data-cy=\"buttons-save-btn\"]").click();
  await expect(page.locator(".v-dialog")).toHaveCount(0);

  await page.getByTestId("open").click();
  await expect(page.locator(".v-dialog").getByText("WHEEL_CT_ENV")).toBeVisible();
});
