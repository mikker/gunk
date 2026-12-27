#!/usr/bin/env bun
// Deploys the server to Cloudflare Workers on a custom domain (default gunk.work).
//
//   bun run deploy:cloudflare [--domain example.com] [--origin https://example.com]
//                             [--secrets-file PATH] [--dry-run]
//
//   bun run deploy:cloudflare --existing-only [--dry-run]  # production code update only
//
// Env: GUNK_DOMAIN, GUNK_SECONDARY_DOMAIN, GUNK_PUBLIC_ORIGIN, GUNK_SECRETS_FILE, and
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (read from
// ~/.config/gunk/cloudflare.env, or GUNK_CLOUDFLARE_ENV, when unset).
// GUNK_CLOUDFLARE_AUTH=oauth uses Wrangler’s login instead of the token.
//
// 1. Secrets: ~/.config/gunk/<domain>.secrets; missing ones are
//    generated once, existing ones never change. `OWNER_PASSWORD=` (empty)
//    turns the legacy owner password off and stays empty. GITHUB_CLIENT_SECRET
//    (environment or the file) ships as a secret, GITHUB_CLIENT_ID,
//    GITHUB_BASE_URL and GITHUB_API_URL as vars.
// 2. Builds the web UI.
// 3. Writes packages/server/wrangler.deploy.cloudflare.json (git-ignored): the
//    committed config plus account_id, the custom-domain route, PUBLIC_ORIGIN
//    and observability, which workerd wouldn't accept in wrangler.jsonc, and
//    any MAX_*_BYTES storage limits (environment, else the secrets file).
// 4. Creates the R2 bucket if it's missing.
// 5. wrangler deploy, uploading the secrets with the new version.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb, cloudflareDomains, ensureSecrets, githubVars, limitVars, loadCloudflareEnv, readBaseConfig, readTarget, requireProductionWorker, run, SERVER_DIR, writeDeployConfig } from "./deploy-lib";

const { domain, origin, secretsFile, dryRun, values } = readTarget({ "existing-only": { type: "boolean" } });
const base = await readBaseConfig();
function wranglerFor(configPath: string) {
  return (...args: string[]) => run([join(SERVER_DIR, "node_modules/.bin/wrangler"), ...args, "-c", configPath], { cwd: SERVER_DIR });
}

if (values["existing-only"]) {
  const { CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!accountId || !token) throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN");
  if (base.name !== "gunk" || domain !== "gunk.work" || origin !== "https://gunk.work" || values["secrets-file"]) {
    throw new Error("--existing-only targets gunk.work and accepts no secrets file");
  }
  await buildWeb();
  // Even with --keep-vars, explicit vars override remote values. Omit routes
  // entirely so Wrangler leaves all custom domains alone, including secondary.
  const configPath = await writeDeployConfig("cloudflare", {
    ...base, account_id: accountId, vars: undefined, routes: undefined, route: undefined,
    workers_dev: false, observability: { enabled: true },
  });
  if (!dryRun) await requireProductionWorker(accountId, token);
  await wranglerFor(configPath)("deploy", "--keep-vars", "--no-experimental-auto-create", ...(dryRun ? ["--dry-run"] : []));
  process.exit(0);
}

const domains = cloudflareDomains(domain, origin, process.env.GUNK_SECONDARY_DOMAIN);

const { accountId } = await loadCloudflareEnv();

const secrets = await ensureSecrets(secretsFile);
await buildWeb();

const config = {
  ...base,
  account_id: accountId,
  routes: domains.routes,
  vars: { ...(base.vars as Record<string, string>), ...domains.vars, ...(await limitVars(secretsFile)), ...(await githubVars(secretsFile, secrets)) },
  observability: { enabled: true },
};
const configPath = await writeDeployConfig("cloudflare", config);
const wrangler = wranglerFor(configPath);

if (dryRun) {
  await wrangler("deploy", "--dry-run");
  process.exit(0);
}

for (const { bucket_name } of (base.r2_buckets ?? []) as { bucket_name: string }[]) {
  await wrangler("r2", "bucket", "info", bucket_name).catch(() => wrangler("r2", "bucket", "create", bucket_name));
}

// Secrets go up with the version (JSON, so no $-expansion), from a private temp file. An empty
// OWNER_PASSWORD is sent as "" (not left out), so a value from an earlier deploy doesn't linger.
const tmp = await mkdtemp(join(tmpdir(), "gunk-deploy-"));
try {
  const secretsJson = join(tmp, "secrets.json");
  await Bun.write(secretsJson, JSON.stringify(secrets));
  await wrangler("deploy", "--secrets-file", secretsJson);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
console.log(`\nDeployed to ${origin}. Secrets: ${secretsFile}`);
