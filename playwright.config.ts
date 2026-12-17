import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
export const E2E_DB = "postgres://networthless:networthless@localhost:5433/networthless_e2e";
export const MASTER_KEY = "RZDiUaxPkhJk6pFkFM28/nULZ1KrsloPX7scAzmlj0c=";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 4,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    reducedMotion: "reduce",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], reducedMotion: "reduce" } },
    { name: "mobile", use: { ...devices["Pixel 7"], reducedMotion: "reduce" } },
  ],
  webServer: {
    command: "node e2e/serve.mjs",
    url: `http://localhost:${PORT}/api/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 600_000,
    env: {
      DATABASE_URL: E2E_DB,
      JOBS_ENABLED: "false",
      ALLOW_REGISTRATION: "true",
      MASTER_KEY,
      COOKIE_SECURE: "false",
    },
  },
});
