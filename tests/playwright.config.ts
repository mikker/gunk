// Playwright (Chromium) tests: the artifact sandbox and a web UI smoke test.
// The server comes from GUNK_E2E_URL (run.ts boots one) or global-setup.ts.

import { defineConfig } from "@playwright/test";

/**
 * The whole run's limit. Under run.ts it is the time left before its watchdog (GUNK_E2E_DEADLINE, ms since
 * the epoch, set from GUNK_E2E_TIMEOUT), less a margin for Playwright to report and tear down, so a slow
 * machine given more time gets it here too. Run alone: GUNK_E2E_TIMEOUT seconds, else the old defaults.
 */
function globalTimeout(): number {
  const deadline = Number(process.env.GUNK_E2E_DEADLINE);
  if (deadline > 0) return Math.max(30_000, deadline - Date.now() - 15_000);
  const limitS = Number(process.env.GUNK_E2E_TIMEOUT);
  if (limitS > 0) return limitS * 1000;
  return process.env.CI ? 220_000 : 180_000;
}

export default defineConfig({
  testDir: "browser",
  globalSetup: "./browser/global-setup.ts",
  fullyParallel: true,
  timeout: 30_000,
  globalTimeout: globalTimeout(),
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? "line" : [["list"]],
  outputDir: "test-results",
  use: { browserName: "chromium", headless: true, trace: "retain-on-failure" },
  // agent-keys.spec.ts changes the org's agent settings (its key, the agent on or off for everyone),
  // which every other spec's agent sees: it runs after them. run.ts runs the two projects one after the
  // other (agent-keys with --no-deps), so agent-keys runs even when a test in main failed.
  projects: [
    { name: "main", testIgnore: /agent-keys\.spec\.ts/ },
    { name: "agent-keys", testMatch: /agent-keys\.spec\.ts/, dependencies: ["main"] },
  ],
});
