#!/usr/bin/env bun
// `bun run e2e`: boots one server (with its own build of the web UI), and runs both suites
// against it: the protocol tests (bun test) and the browser tests (Playwright,
// Chromium). TOILET_E2E_RUNTIME=celld runs them on `celld dev` instead.
//
//   bun run e2e                     # everything
//   bun run e2e -- --protocol       # only the bun tests
//   bun run e2e -- --browser        # only Playwright
//   TOILET_E2E_URL=http://… bun run e2e   # against a server you started

import { join } from "node:path";
import { startServer } from "./lib/server";

const here = import.meta.dir;
const args = process.argv.slice(2);
const only = args.includes("--protocol") ? "protocol" : args.includes("--browser") ? "browser" : null;
const started = performance.now();

const server = process.env.TOILET_E2E_URL ? null : await startServer();
const env = { ...process.env, TOILET_E2E_URL: process.env.TOILET_E2E_URL ?? server!.base };
console.log(`e2e: server at ${env.TOILET_E2E_URL}${process.env.TOILET_E2E_RUNTIME === "celld" ? " (celld)" : ""}`);

let failed = false;
try {
  if (only !== "browser") {
    const p = Bun.spawn(["bun", "test", "./protocol", "--timeout", "60000"], { cwd: here, env, stdout: "inherit", stderr: "inherit" });
    failed ||= (await p.exited) !== 0;
  }
  if (only !== "protocol") {
    // Downloads Chromium on first use; a no-op (well under a second) once it's there.
    const install = Bun.spawnSync([join(here, "node_modules/.bin/playwright"), "install", "chromium"], { cwd: here, stdout: "inherit", stderr: "inherit" });
    if (install.exitCode !== 0) throw new Error("playwright install chromium failed");
    const p = Bun.spawn([join(here, "node_modules/.bin/playwright"), "test"], { cwd: here, env, stdout: "inherit", stderr: "inherit" });
    failed ||= (await p.exited) !== 0;
  }
} finally {
  await server?.stop();
}

console.log(`e2e: ${failed ? "FAILED" : "passed"} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
