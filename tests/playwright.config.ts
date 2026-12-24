// Playwright (Chromium) tests: the artifact sandbox and a web UI smoke test.
// The server comes from GUNK_E2E_URL (run.ts boots one) or global-setup.ts.

import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "browser",
  globalSetup: "./browser/global-setup.ts",
  fullyParallel: true,
  timeout: 30_000,
  globalTimeout: process.env.CI ? 220_000 : 180_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? "line" : [["list"]],
  outputDir: "test-results",
  use: { browserName: "chromium", headless: true, trace: "retain-on-failure" },
  // agent-keys.spec.ts changes the org's agent settings (its key, the agent on or off for everyone),
  // which every other spec's agent sees: it runs after them.
  projects: [
    { name: "main", testIgnore: /agent-keys\.spec\.ts/ },
    { name: "agent-keys", testMatch: /agent-keys\.spec\.ts/, dependencies: ["main"] },
  ],
});
