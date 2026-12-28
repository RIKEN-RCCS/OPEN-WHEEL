import { defineConfig, devices } from "@playwright/test";

//client components in a real browser (T3, documentMD/design/testing.md).
//Each test mounts a story (playwright-ct/stories) in the gallery page served by Vite; no WHEEL server is used.
const port = Number(process.env.WHEEL_CT_PORT || 5175);

export default defineConfig({
  testDir: "./playwright-ct",
  testMatch: "**/*.spec.js",
  outputDir: "./playwright-ct-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-ct-report" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}/`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: process.env.WHEEL_PW_VIDEO ? "on" : "off"
  },
  webServer: {
    command: `npx vite --config playwright-ct/vite.config.js --port ${port} --strictPort`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120000
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } }
    }
  ]
});
