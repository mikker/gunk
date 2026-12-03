#!/usr/bin/env bun
// Deploys the server to Cloudflare Workers on a custom domain (default gunk.work).
//
//   bun run deploy:cloudflare [--domain example.com] [--origin https://example.com]
//                             [--secrets-file PATH] [--dry-run]
//
// Env: TOILET_DOMAIN, TOILET_PUBLIC_ORIGIN, TOILET_SECRETS_FILE, and
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (read from
// ~/.config/toilet-store/cloudflare.env, or TOILET_CLOUDFLARE_ENV, when unset).
//
// 1. Secrets: ~/.config/toilet-store/<domain>.secrets; missing ones are
//    generated once, existing ones never change.
// 2. Builds the web UI.
// 3. Writes packages/server/wrangler.deploy.cloudflare.json (git-ignored): the
//    committed config plus account_id, the custom-domain route, PUBLIC_ORIGIN
//    and observability, which celld wouldn't accept in wrangler.jsonc.
// 4. Creates the R2 bucket if it's missing.
// 5. wrangler deploy, uploading the secrets with the new version.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb, CONFIG_DIR, ensureSecrets, parseEnv, readBaseConfig, readTarget, run, SERVER_DIR, writeDeployConfig } from "./deploy-lib";

const { domain, origin, secretsFile, dryRun } = readTarget();

if (!process.env.CLOUDFLARE_API_TOKEN) {
  const credFile = Bun.file(process.env.TOILET_CLOUDFLARE_ENV ?? join(CONFIG_DIR, "cloudflare.env"));
  if (await credFile.exists()) Object.assign(process.env, parseEnv(await credFile.text()));
}
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId || !process.env.CLOUDFLARE_API_TOKEN) {
  throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (or put them in ~/.config/toilet-store/cloudflare.env)");
}

const secrets = await ensureSecrets(secretsFile);
await buildWeb();

const base = await readBaseConfig();
const config = {
  ...base,
  account_id: accountId,
  routes: [{ pattern: domain, custom_domain: true }],
  vars: { ...(base.vars as Record<string, string>), PUBLIC_ORIGIN: origin },
  observability: { enabled: true },
};
const configPath = await writeDeployConfig("cloudflare", config);
const wrangler = (...args: string[]) => run([join(SERVER_DIR, "node_modules/.bin/wrangler"), ...args, "-c", configPath], { cwd: SERVER_DIR });

if (dryRun) {
  await wrangler("deploy", "--dry-run");
  process.exit(0);
}

for (const { bucket_name } of (base.r2_buckets ?? []) as { bucket_name: string }[]) {
  await wrangler("r2", "bucket", "info", bucket_name).catch(() => wrangler("r2", "bucket", "create", bucket_name));
}

// Secrets go up with the version (JSON, so no $-expansion), from a private temp file.
const tmp = await mkdtemp(join(tmpdir(), "toilet-deploy-"));
try {
  const secretsJson = join(tmp, "secrets.json");
  await Bun.write(secretsJson, JSON.stringify(secrets));
  await wrangler("deploy", "--secrets-file", secretsJson);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
console.log(`\nDeployed to ${origin}. Secrets: ${secretsFile}`);
