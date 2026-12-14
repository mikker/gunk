import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCloudflareEnv } from "./deploy-lib";

test("OAuth loads only the account from disk and drops inherited API credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "goop-auth-"));
  try {
    const file = join(dir, "cloudflare.env");
    await Bun.write(file, "CLOUDFLARE_ACCOUNT_ID=saved\nCLOUDFLARE_API_TOKEN=stored\nCLOUDFLARE_API_KEY=stored");
    const opts = { GOOP_CLOUDFLARE_AUTH: "oauth", GOOP_CLOUDFLARE_ENV: file };
    const env: Record<string, string> = {
      ...opts,
      CLOUDFLARE_API_TOKEN: "dns",
      CLOUDFLARE_API_KEY: "dummy",
      CF_API_TOKEN: "legacy-token",
      CF_API_KEY: "legacy-key",
    };
    expect(await loadCloudflareEnv(env)).toEqual({ accountId: "saved" });
    expect(env).toEqual({ ...opts, CLOUDFLARE_ACCOUNT_ID: "saved" });
    expect(await loadCloudflareEnv({ ...opts, CLOUDFLARE_ACCOUNT_ID: "shell" })).toEqual({ accountId: "shell" });

    const defaults = { GOOP_CLOUDFLARE_ENV: file };
    expect(await loadCloudflareEnv(defaults)).toEqual({ accountId: "saved" });
    expect(defaults).toHaveProperty("CLOUDFLARE_API_TOKEN", "stored");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("only explicit OAuth allows an account without a token", async () => {
  const opts = { GOOP_CLOUDFLARE_ENV: join(import.meta.dir, "missing.env.test-fixture") };
  const env = { ...opts, CLOUDFLARE_ACCOUNT_ID: "shell" };
  await expect(loadCloudflareEnv(env)).rejects.toThrow("CLOUDFLARE_API_TOKEN");
  await expect(loadCloudflareEnv({ ...opts, GOOP_CLOUDFLARE_AUTH: "oauth" })).rejects.toThrow("CLOUDFLARE_ACCOUNT_ID");
  expect(await loadCloudflareEnv({ ...env, GOOP_CLOUDFLARE_AUTH: "oauth" })).toEqual({ accountId: "shell" });
  expect(await loadCloudflareEnv({ ...env, CLOUDFLARE_API_TOKEN: "dummy" })).toEqual({ accountId: "shell" });
});
