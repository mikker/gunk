#!/usr/bin/env bun
// Serves this checkout on self-hosted workerd, in the foreground (run it under
// systemd or similar). workerd has no secret store, so the secrets go into
// `vars` of a project config outside the repo.
//
//   bun run deploy:workerd [--domain example.com] [--origin URL] [--secrets-file PATH]
//                          [--listen 127.0.0.1:8080] [--state DIR] [--dry-run]
//                          [-- …more workerd serve args, e.g. --cluster-addr 10.0.0.1:7000]
//
// Env: GUNK_DOMAIN, GUNK_PUBLIC_ORIGIN, GUNK_SECRETS_FILE, MAX_*_BYTES storage
// limits (else from the secrets file), WORKERD (the binary; default wrangler's),
// plus workerd's own: WORKERD_CLUSTER_KEY, WORKERD_CLUSTER_BUCKET, AWS_* for a
// cluster.
//
// 1. Secrets: ~/.config/gunk/<domain>.secrets, generated once if missing;
//    `OWNER_PASSWORD=` (empty) means the legacy owner password is off. GitHub
//    sign-in: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_BASE_URL and
//    GITHUB_API_URL from the environment or the secrets file, into `vars`.
// 2. Builds the web UI into packages/server/public/_/.
// 3. Writes the project to <state>/project (wrangler.json, mode 0600, beside
//    symlinks to packages/server/src and public). <state> defaults to
//    ~/.local/share/gunk/<domain>; Durable Objects and R2 live in <state>/data.
//    <state>, data/ and project/ are created (or tightened to) mode 0700.
// 4. workerd serve --experimental, listening on --listen (default 127.0.0.1:8080).
//
// workerd doesn't terminate TLS: front it with Caddy, `tailscale serve` or
// Cloudflare, as for celld (AGENTS.md).

import { homedir } from "node:os";
import { join } from "node:path";
import { privateDir, serveArgs, workerdBin, workerdEnv, writeWorkerdProject } from "../packages/server/scripts/workerd";
import { buildWeb, ensureSecrets, githubVars, limitVars, readTarget, SERVER_DIR } from "./deploy-lib";

const { domain, origin, secretsFile, dryRun, rest, values } = readTarget({ listen: { type: "string" }, state: { type: "string" } });
const listen = (values.listen as string | undefined) ?? "127.0.0.1:8080";
const state = (values.state as string | undefined) ?? join(homedir(), ".local/share/gunk", domain);

const secrets = await ensureSecrets(secretsFile);
const limits = await limitVars(secretsFile);
const github = await githubVars(secretsFile, secrets);
await buildWeb();

const config = await writeWorkerdProject(join(state, "project"), { vars: { PUBLIC_ORIGIN: origin, ...limits, ...github, ...secrets } });
// Owner-only: data/ holds every item's SQLite database and files, project/ the secrets.
await privateDir(state);
await privateDir(join(state, "data"));
const cmd = [workerdBin(SERVER_DIR), ...serveArgs(config, { listen, dataDir: join(state, "data") }), ...rest];
console.log(`$ ${cmd.join(" ")}`);
if (dryRun) process.exit(0);

const proc = Bun.spawn(cmd, { cwd: join(state, "project"), stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, ...workerdEnv(SERVER_DIR) } });
// workerd drains on SIGTERM (and hands its objects to its peers in a cluster): pass signals on.
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => proc.kill(sig));
process.exit(await proc.exited);
