// workerd integration tests (*.workers.test.ts). `bun test` skips them; `bun run
// test` runs both. Two projects:
//
//   worker   the real Worker, IndexDO and ItemDO (src/index.ts).
//            GUNK_FAKE_ITEMDO=1 swaps in the in-memory FakeItem as ItemDO,
//            to test the Worker on its own.
//   item-do  the real ItemDO with a recording IndexDO stand-in
//            (src/testing/entry.ts), to test ItemDO on its own.
//   agent    the real Worker with AgentDO on pi-ai's faux model
//            (src/testing/agent-entry.ts), for agent.workers.test.ts.
//   limits   the real Worker with the storage limits overridden through
//            MAX_*_BYTES (LIMIT_ENV), as a deployment would set them.

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export const TEST_SECRETS = {
  OWNER_PASSWORD: "test-password",
  BOOTSTRAP_TOKEN: "gk_test_bootstrap",
  SIGNING_KEY: "test-signing-key-0123456789abcdef",
  AGENT_KEY_SECRET: "test-agent-key-secret-0123456789abcdef",
};

/**
 * GitHub OAuth for the `worker` project, pointed at hosts the tests answer
 * themselves (api-auth.workers.test.ts swaps globalThis.fetch for a fake GitHub).
 */
export const GITHUB_ENV = {
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  GITHUB_BASE_URL: "https://github.test",
  GITHUB_API_URL: "https://api.github.test",
};

/** Storage limit overrides for the `limits` project: tiny files, a raised body. */
export const LIMIT_ENV = {
  MAX_FILE_BYTES: "1KB",
  MAX_ITEM_BYTES: "1.5 KB",
  MAX_BODY_BYTES: "6MB",
};

const fake = process.env.GUNK_FAKE_ITEMDO === "1";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            ...(fake ? { main: "./src/testing/test-worker.ts" } : {}),
            miniflare: { bindings: { ...TEST_SECRETS, ...GITHUB_ENV } },
          }),
        ],
        test: { name: "worker", include: ["src/**/*.workers.test.ts"], exclude: ["src/item-do.workers.test.ts", "src/limits.workers.test.ts", "src/agent.workers.test.ts", "src/agent-live.workers.test.ts"] },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            main: "./src/testing/entry.ts",
            miniflare: { bindings: TEST_SECRETS },
          }),
        ],
        test: { name: "item-do", include: ["src/item-do.workers.test.ts"] },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: { bindings: { ...TEST_SECRETS, ...LIMIT_ENV } },
          }),
        ],
        test: { name: "limits", include: ["src/limits.workers.test.ts"] },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            main: "./src/testing/agent-entry.ts",
            miniflare: { bindings: TEST_SECRETS },
          }),
        ],
        test: { name: "agent", include: ["src/agent.workers.test.ts", "src/agent-live.workers.test.ts"], testTimeout: 60_000 },
      },
    ],
  },
});
