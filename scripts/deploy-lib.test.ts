import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudflareDomains, ensureSecrets, loadCloudflareEnv, requireProductionWorker } from "./deploy-lib";

test("OAuth loads only the account from disk and drops inherited API credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gunk-auth-"));
  try {
    const file = join(dir, "cloudflare.env");
    await Bun.write(file, "CLOUDFLARE_ACCOUNT_ID=saved\nCLOUDFLARE_API_TOKEN=stored\nCLOUDFLARE_API_KEY=stored");
    const opts = { GUNK_CLOUDFLARE_AUTH: "oauth", GUNK_CLOUDFLARE_ENV: file };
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

    const defaults = { GUNK_CLOUDFLARE_ENV: file };
    expect(await loadCloudflareEnv(defaults)).toEqual({ accountId: "saved" });
    expect(defaults).toHaveProperty("CLOUDFLARE_API_TOKEN", "stored");
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("only explicit OAuth allows an account without a token", async () => {
  const opts = { GUNK_CLOUDFLARE_ENV: join(import.meta.dir, "missing.env.test-fixture") };
  const env = { ...opts, CLOUDFLARE_ACCOUNT_ID: "shell" };
  await expect(loadCloudflareEnv(env)).rejects.toThrow("CLOUDFLARE_API_TOKEN");
  await expect(loadCloudflareEnv({ ...opts, GUNK_CLOUDFLARE_AUTH: "oauth" })).rejects.toThrow("CLOUDFLARE_ACCOUNT_ID");
  expect(await loadCloudflareEnv({ ...env, GUNK_CLOUDFLARE_AUTH: "oauth" })).toEqual({ accountId: "shell" });
  expect(await loadCloudflareEnv({ ...env, CLOUDFLARE_API_TOKEN: "dummy" })).toEqual({ accountId: "shell" });
});

test("Cloudflare adds one optional custom domain without replacing the primary", () => {
  const config = (host?: string) => cloudflareDomains("main.test", "https://main.test", host);
  const primary = { pattern: "main.test", custom_domain: true };
  expect(config()).toEqual({ routes: [primary], vars: { PUBLIC_ORIGIN: "https://main.test" } });
  expect(config("Two.test")).toEqual({
    routes: [primary, { pattern: "two.test", custom_domain: true }],
    vars: { PUBLIC_ORIGIN: "https://main.test", SECONDARY_ORIGIN: "https://two.test" },
  });
  for (const bad of ["MAIN.test", "*.test", "https://two.test", "two.test/", "two.test:443", "127.0.0.1", "two..test"]) {
    expect(() => config(bad)).toThrow("GUNK_SECONDARY_DOMAIN");
  }
});

test("existing-only refuses absent Workers, API errors and mismatched production bindings", async () => {
  const bindings = [
    { name: "PUBLIC_ORIGIN", type: "plain_text", text: "https://gunk.work" },
    { name: "SIGNING_KEY", type: "secret_text" },
    { name: "BOOTSTRAP_TOKEN", type: "secret_text" },
  ];
  const verify = (body: unknown, status = 200) => requireProductionWorker("account", "dummy", async (url) => {
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/account/workers/scripts/gunk/settings");
    return Response.json(body, { status });
  });
  const production = { success: true, result: { bindings } };
  await verify(production);
  await expect(verify({}, 404)).rejects.toThrow("HTTP 404");
  await expect(verify({ ...production, success: false })).rejects.toThrow("Cannot verify");
  for (const binding of bindings) {
    const result = { bindings: bindings.filter(b => b !== binding) };
    await expect(verify({ success: true, result })).rejects.toThrow("Cannot verify");
  }
});

test("AGENT_KEY_SECRET is generated once, beside secrets that already exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gunk-secrets-"));
  try {
    const file = join(dir, "x.secrets");
    await Bun.write(file, "OWNER_PASSWORD=\nBOOTSTRAP_TOKEN=gk_old\nSIGNING_KEY=old-key\n");
    const first = await ensureSecrets(file);
    expect(first).toMatchObject({ OWNER_PASSWORD: "", BOOTSTRAP_TOKEN: "gk_old", SIGNING_KEY: "old-key" });
    expect(first.AGENT_KEY_SECRET).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await ensureSecrets(file)).toEqual(first);
    expect(await Bun.file(file).text()).toContain(`AGENT_KEY_SECRET=${first.AGENT_KEY_SECRET}\n`);
  } finally {
    await rm(dir, { recursive: true });
  }
});
