import { defineConfig, devices } from "@playwright/test";

//E2E (T4, documentMD/design/testing.md): Playwright drives a real WHEEL server.
//The server is started separately (npm run test:pw:start -w test) or given by WHEEL_URL.
export default defineConfig({
  testDir: "./playwright",
  outputDir: "./playwright-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : "list",
  use: {
    baseURL: process.env.WHEEL_URL || "http://localhost:8089",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    //record videos only when asked: WHEEL_PW_VIDEO=1 npx playwright test <tests> (test/README.md)
    video: process.env.WHEEL_PW_VIDEO ? "on" : "off"
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } }
    }
  ]
});
