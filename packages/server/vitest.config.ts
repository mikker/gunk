// workerd integration tests (*.workers.test.ts). `bun test` skips them; `bun run
// test` runs both. TOILET_FAKE_ITEMDO=1 swaps in the in-memory FakeItem as
// ItemDO, to test the Worker on its own.

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export const TEST_SECRETS = {
  OWNER_PASSWORD: "test-password",
  BOOTSTRAP_TOKEN: "ts_test_bootstrap",
  SIGNING_KEY: "test-signing-key-0123456789abcdef",
};

const fake = process.env.TOILET_FAKE_ITEMDO === "1";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      ...(fake ? { main: "./src/testing/test-worker.ts" } : {}),
      miniflare: { bindings: TEST_SECRETS },
    }),
  ],
  test: { include: ["src/**/*.workers.test.ts"] },
});
