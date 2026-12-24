#!/usr/bin/env bun
// `bun run e2e`: boots one server (with its own build of the web UI), and runs both suites
// against it: the protocol tests (bun test) and the browser tests (Playwright,
// Chromium). GUNK_E2E_RUNTIME=workerd runs them on `workerd serve`, =celld on
// `celld dev`, instead.
//
//   bun run e2e                     # everything
//   bun run e2e -- --protocol       # only the bun tests
//   bun run e2e -- --browser        # only Playwright
//   GUNK_E2E_URL=http://… bun run e2e   # against a server you started
//   GUNK_E2E_TIMEOUT=600 bun run e2e    # the whole run's limit in seconds (default 300)

import { join } from "node:path";
import { type FakeAnthropic, startFakeAnthropic } from "./lib/fake-anthropic";
import { type FakeGithub, startFakeGithub } from "./lib/fake-github";
import { runtime, startServer } from "./lib/server";

const here = import.meta.dir;
const args = process.argv.slice(2);
const only = args.includes("--protocol") ? "protocol" : args.includes("--browser") ? "browser" : null;
const started = performance.now();
const children = new Set<{ kill(signal?: number): void }>();
let server: Awaited<ReturnType<typeof startServer>> | null = null;
// The server's GitHub (PLAN-AUTH §2.3): a fake the auth tests program over HTTP.
let github: FakeGithub | null = null;
// The agent's model (PLAN-AGENT): a fake Messages API the agent tests script, reached through a key
// they store with its URL as base URL. workerd refuses connections to loopback, so there they skip.
let anthropic: FakeAnthropic | null = null;

// A watchdog for the whole run: a hang anywhere fails it instead of stalling.
const limitS = Number(process.env.GUNK_E2E_TIMEOUT ?? 300);
const watchdog = setTimeout(async () => {
  console.error(`e2e: FAILED: timed out after ${limitS} s (GUNK_E2E_TIMEOUT)`);
  for (const c of children) c.kill(9);
  await Promise.race([server?.stop(), Bun.sleep(10_000)]);
  await github?.stop();
  await anthropic?.stop();
  process.exit(1);
}, limitS * 1000);

/** Runs a command with inherited output and returns whether it exited 0. */
async function step(cmd: string[], extra: Record<string, string | undefined> = {}): Promise<boolean> {
  const p = Bun.spawn(cmd, { cwd: here, env: { ...process.env, ...extra }, stdout: "inherit", stderr: "inherit" });
  children.add(p);
  const code = await p.exited;
  children.delete(p);
  return code === 0;
}

try {
  if (!process.env.GUNK_E2E_URL) {
    github = await startFakeGithub();
    if (runtime() !== "workerd") anthropic = await startFakeAnthropic();
    server = await startServer({ vars: github.vars });
  }
} catch (e) {
  console.error(`e2e: FAILED: the server didn't start\n${String(e)}`);
  await github?.stop();
  await anthropic?.stop();
  process.exit(1);
}
// GUNK_E2E_GITHUB: the fake GitHub's URL, only when this run wired the server to it.
// GUNK_E2E_ANTHROPIC: the fake model's URL, likewise.
const env: Record<string, string> = {
  GUNK_E2E_URL: process.env.GUNK_E2E_URL ?? server!.base,
  // Playwright's globalTimeout ends before the watchdog (playwright.config.ts).
  GUNK_E2E_DEADLINE: String(Date.now() - (performance.now() - started) + limitS * 1000),
  ...(github ? { GUNK_E2E_GITHUB: github.url } : {}),
  ...(anthropic ? { GUNK_E2E_ANTHROPIC: anthropic.url } : {}),
};
console.log(`e2e: server at ${env.GUNK_E2E_URL}${runtime() === "wrangler" ? "" : ` (${runtime()})`}`);

let failed = false;
try {
  if (only !== "browser") failed ||= !(await step(["bun", "test", "./protocol", "--timeout", "60000"], env));
  if (only !== "protocol") {
    const playwright = join(here, "node_modules/.bin/playwright");
    // Downloads Chromium on first use; a no-op (well under a second) once it's there.
    if (!(await step([playwright, "install", "chromium"]))) throw new Error("playwright install chromium failed");
    // Two runs, so agent-keys.spec.ts (which changes the org's agent settings) still runs after the
    // rest when one of them failed: as a dependency it would be skipped.
    failed = !(await step([playwright, "test", "--project", "main"], env)) || failed;
    failed = !(await step([playwright, "test", "--project", "agent-keys", "--no-deps"], env)) || failed;
  }
} catch (e) {
  failed = true;
  console.error(String(e));
} finally {
  await server?.stop();
  await github?.stop();
  await anthropic?.stop();
  clearTimeout(watchdog);
}

console.log(`e2e: ${failed ? "FAILED" : "passed"} in ${((performance.now() - started) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
