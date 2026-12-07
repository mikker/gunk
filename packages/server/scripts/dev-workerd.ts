#!/usr/bin/env bun
// `bun run dev:workerd`: the server on self-hosted workerd, reloading on change.
//
//   bun run dev:workerd [-- --port 8788] [--host 0.0.0.0] [--clean]
//
// Secrets (and any MAX_*_BYTES) come from .dev.vars, as for wrangler dev; they
// go into `vars` of the project in .wrangler/workerd-dev/ (git-ignored), and
// state persists in .wrangler/workerd-dev/state. --clean wipes it first.

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseDevVars, privateDir, SERVER_DIR, serveArgs, workerdBin, workerdEnv, writeWorkerdProject } from "./workerd";

const { values } = parseArgs({
  options: { port: { type: "string", default: "8787" }, host: { type: "string", default: "127.0.0.1" }, clean: { type: "boolean" } },
});
const dir = join(SERVER_DIR, ".wrangler/workerd-dev");
if (values.clean) await rm(dir, { recursive: true, force: true });

const devVars = Bun.file(join(SERVER_DIR, ".dev.vars"));
if (!(await devVars.exists())) throw new Error("No .dev.vars: cp packages/server/.dev.vars.example packages/server/.dev.vars");
const config = await writeWorkerdProject(dir, { vars: parseDevVars(await devVars.text()) });

await privateDir(join(dir, "state"));
const args = serveArgs(config, { listen: `${values.host}:${values.port}`, dataDir: join(dir, "state"), watch: true });
const proc = Bun.spawn([workerdBin(), ...args], { cwd: dir, stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, ...workerdEnv() } });
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => proc.kill(sig));
process.exit(await proc.exited);
