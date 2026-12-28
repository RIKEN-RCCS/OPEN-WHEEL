import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures.js";

//S7 (documentMD/design/testing.md): with authentication enabled (the wheel_auth container of test/compose.yml), the
//screens go through the login page. The redirects themselves are checked in
//server/test/app/routes/authIntegration.js (T1).

const authURL = process.env.WHEEL_AUTH_URL || "http://localhost:8090";
const user = "anonymous";
const password = process.env.WHEEL_TEST_LOGIN_PASSWORD || "WheelTest123!";

test.use({ baseURL: authURL });

/**
 * log in on the login page
 * @param {object} page - Playwright page
 * @param {string} name - user name
 * @param {string} pw - password
 */
async function login(page, name, pw) {
  await page.locator("[data-cy=\"username\"] input").fill(name);
  await page.locator("[data-cy=\"password\"] input").fill(pw);
  await page.locator("[data-cy=\"submit\"] button").click();
}

test("S7 login, then create and open a project", async ({ page })=>{
  test.setTimeout(120000);
  //1. a page opened without login goes to the login page
  await page.goto("./home");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("[data-cy=\"username\"]")).toBeVisible();

  //2. a wrong user name or password is not accepted
  await login(page, "hoge", "huga");
  await expect(page).toHaveURL(/\/login$/);
  await login(page, user, "huga");
  await expect(page).toHaveURL(/\/login$/);

  //3. after the login, the home page is shown, and a project can be created and opened
  await login(page, user, password);
  await expect(page).toHaveURL(/\/home$/);
  const name = `S7_${randomUUID().slice(0, 8)}`;
  await page.locator("[data-cy=\"home-new-btn\"]").click();
  await page.locator("[data-cy=\"home-project_name-text_field\"] input").fill(name);
  await page.locator("[data-cy=\"buttons-create-btn\"]").click();
  const row = page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr").filter({ hasText: name });
  await expect(row).toHaveCount(1);

  try {
    await row.locator("input[type=\"checkbox\"]").check();
    await page.locator("[data-cy=\"home-open-btn\"]").click();
    await expect(page).toHaveURL(/\/workflow$/);
    await expect(page.locator("[data-cy=\"workflow-project_name-text\"]")).toContainText(name);
  } finally {
    await page.goto("./home");
    await page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr").filter({ hasText: name })
      .locator("input[type=\"checkbox\"]")
      .check();
    await page.locator("[data-cy=\"home-remove-btn\"]").click();
    await page.locator("[data-cy=\"buttons-remove-btn\"]").click();
    await expect(page.locator("[data-cy=\"home-project_list-data_table\"] tbody tr").filter({ hasText: name })).toHaveCount(0);
  }
});
