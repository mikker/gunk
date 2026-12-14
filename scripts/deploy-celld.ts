#!/usr/bin/env bun
// Deploys the server to a celld fleet bucket. celld has no secret store, so
// the secrets go into `vars` of a deploy-time config copy.
//
//   bun run deploy:celld --bucket s3://BUCKET [--domain example.com] [--origin URL]
//                        [--secrets-file PATH] [--dry-run] [-- …more celld deploy args]
//
// Env: CELLD_BUCKET (instead of --bucket), GOOP_DOMAIN, GOOP_PUBLIC_ORIGIN,
// GOOP_SECRETS_FILE, MAX_*_BYTES storage limits (else from the secrets file),
// plus celld's own (S3_ENDPOINT, AWS_REGION, AWS credentials).
//
// Secrets: ~/.config/goop/<domain>.secrets, generated once if missing;
// `OWNER_PASSWORD=` (empty) means the legacy owner password is off. GitHub
// sign-in: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_BASE_URL and
// GITHUB_API_URL from the environment or the secrets file, all into `vars`.
// The copy is packages/server/wrangler.deploy.celld.json (git-ignored, mode
// 0600), removed after the deploy.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { buildWeb, ensureSecrets, githubVars, limitVars, readBaseConfig, readTarget, run, SERVER_DIR, writeDeployConfig } from "./deploy-lib";

const { origin, secretsFile, dryRun, rest, values } = readTarget({ bucket: { type: "string" } });
const bucket = (values.bucket as string | undefined) ?? process.env.CELLD_BUCKET;
if (!bucket && !dryRun) throw new Error("Pass --bucket s3://BUCKET (or set CELLD_BUCKET)");

const secrets = await ensureSecrets(secretsFile);
await buildWeb();

const base = await readBaseConfig();
const configPath = await writeDeployConfig("celld", {
  ...base,
  vars: {
    ...(base.vars as Record<string, string>),
    PUBLIC_ORIGIN: origin,
    ...(await limitVars(secretsFile)),
    ...(await githubVars(secretsFile, secrets)),
    ...secrets,
  },
});

try {
  await run(["celld", "deploy", configPath, ...(bucket ? ["--bucket", bucket] : []), ...(dryRun ? ["--dry-run"] : []), ...rest], {
    cwd: SERVER_DIR,
    // celld bundles with esbuild from PATH; it's a devDependency of @goop/server.
    env: { PATH: `${join(SERVER_DIR, "node_modules/.bin")}:${process.env.PATH}` },
  });
} finally {
  await rm(configPath, { force: true }); // it holds the secrets
}
