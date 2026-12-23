// Boots a real server for the end-to-end tests: `wrangler dev` on a random
// port, with its own secrets and state in a temp folder (the pattern of
// packages/server/scripts/smoke.ts and packages/cli/src/cli.e2e.test.ts).
//
// Uses node:* only, so it runs under Bun (protocol tests, run.ts) and under
// Node (Playwright's global setup) alike.
//
// Each server gets its own build of the web UI in its temp folder (about a
// second), not packages/server/public/_/: `bun run test` runs the packages in
// parallel, and the server's own tests rebuild that folder mid-run, which made
// wrangler dev reload and drop our sockets.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveArgs, WORKERD_READY, workerdBin, workerdEnv, writeWorkerdProject } from "../../packages/server/scripts/workerd";

export const SECRETS = {
  OWNER_PASSWORD: "e2e-owner-password",
  BOOTSTRAP_TOKEN: "gk_e2e_bootstrap_token",
  SIGNING_KEY: "e2e-signing-key-0123456789abcdef0123456789abcdef",
  AGENT_KEY_SECRET: "e2e-agent-key-secret-0123456789abcdef0123456789",
} as const;

export type Server = { base: string; stop: () => Promise<void> };

const repo = join(import.meta.dirname, "../..");
export const serverDir = join(repo, "packages/server");

/** The server the tests should use: GUNK_E2E_URL when set (run.ts boots one), else a fresh one. */
export async function useServer(): Promise<Server> {
  const url = process.env.GUNK_E2E_URL;
  if (url) return { base: url.replace(/\/$/, ""), stop: async () => {} };
  return startServer();
}

/** The runtime under test: GUNK_E2E_RUNTIME, `wrangler` (the default), `workerd` or `celld`. */
export function runtime(): "wrangler" | "workerd" | "celld" {
  const r = process.env.GUNK_E2E_RUNTIME;
  return r === "workerd" || r === "celld" ? r : "wrangler";
}

/**
 * Boots `wrangler dev`; with GUNK_E2E_RUNTIME=workerd, `workerd serve
 * --experimental` (wrangler's own workerd, or $WORKERD); with
 * GUNK_E2E_RUNTIME=celld, `celld dev` (needs celld on PATH). workerd and celld
 * want the code inside the project, so they get a temp copy of wrangler.jsonc
 * beside a symlink to src/ (and the assets, which must be a real folder).
 * workerd has no .dev.vars: the secrets go into the copy's `vars`.
 *
 * `state` (wrangler only) is the --persist-to folder, e.g. one a test filled
 * first with `wrangler r2 object put --local --persist-to`; it isn't removed.
 * `vars` are more env vars beside SECRETS (e.g. a fake GitHub's, fake-github.ts).
 */
export async function startServer(opts: { state?: string; vars?: Record<string, string> } = {}): Promise<Server> {
  const port = 20000 + Math.floor(Math.random() * 10000);
  const base = `http://127.0.0.1:${port}`;
  const work = await mkdtemp(join(tmpdir(), "gunk-e2e-"));
  const allVars: Record<string, string> = { ...SECRETS, ...opts.vars };
  const vars = Object.entries(allVars).map(([k, v]) => `${k}=${v}\n`).join("");
  const bin = join(serverDir, "node_modules/.bin");
  const env = { ...process.env, NO_COLOR: "1", CI: "1", PATH: `${bin}:${process.env.PATH ?? ""}` };
  const kind = runtime();
  const assets = join(work, "public");
  await buildWeb(join(assets, "_"));
  let proc: ChildProcess;
  if (kind === "workerd") {
    const config = await writeWorkerdProject(work, { vars: allVars, serverDir });
    const args = serveArgs(config, { listen: `127.0.0.1:${port}`, dataDir: opts.state ?? join(work, "state") });
    proc = spawn(workerdBin(serverDir), args, { cwd: work, stdio: ["ignore", "pipe", "pipe"], env: { ...env, ...workerdEnv(serverDir) } });
  } else if (kind === "celld") {
    const config = (await readFile(join(serverDir, "wrangler.jsonc"), "utf8"))
      .replace(/^\s*"\$schema".*$/m, "");
    await symlink(join(serverDir, "src"), join(work, "src"));
    await writeFile(join(work, "wrangler.jsonc"), config);
    await writeFile(join(work, ".dev.vars"), vars);
    proc = spawn("celld", ["dev", work, "--port", String(port), "--no-watch"], { cwd: work, stdio: ["ignore", "pipe", "pipe"], env });
  } else {
    const envFile = join(work, "dev.vars");
    await writeFile(envFile, vars);
    proc = spawn(
      join(bin, "wrangler"),
      ["dev", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", opts.state ?? join(work, "state"), "--env-file", envFile, "--assets", assets, "--show-interactive-dev-session=false"],
      { cwd: serverDir, stdio: ["ignore", "pipe", "pipe"], env },
    );
  }
  const ready = kind === "workerd" ? WORKERD_READY : kind === "celld" ? /ready\s+http/ : /Ready on/;
  let output = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for the server\n${output}`)), 90_000);
      const onData = (chunk: Buffer) => {
        output += chunk.toString();
        if (ready.test(output)) {
          clearTimeout(timer);
          resolve();
        }
      };
      proc.stdout!.on("data", onData);
      proc.stderr!.on("data", onData);
      proc.once("error", reject);
      proc.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`the server exited (${code})\n${output}`));
      });
    });
  } catch (e) {
    await kill(proc);
    await rm(work, { recursive: true, force: true });
    throw e;
  }
  return {
    base,
    stop: async () => {
      await kill(proc);
      await rm(work, { recursive: true, force: true });
    },
  };
}

/** `vite build` of packages/web into `outDir`. */
async function buildWeb(outDir: string): Promise<void> {
  const vite = join(repo, "packages/web/node_modules/.bin/vite");
  const proc = spawn(vite, ["build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], {
    cwd: join(repo, "packages/web"),
    // Match the deployed build: inherited development/test mode strips SW registration.
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stdout!.on("data", (c: Buffer) => (output += c.toString()));
  proc.stderr!.on("data", (c: Buffer) => (output += c.toString()));
  // Every spawn listens for "error": an unhandled spawn failure under Bun leaves
  // the process spinning at 100% CPU on a promise that never settles.
  const code = await new Promise<number | null>((resolve, reject) => {
    const t = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`vite build timed out after 60 s\n${output}`));
    }, 60_000);
    proc.once("exit", (c) => (clearTimeout(t), resolve(c)));
    proc.once("error", (e) => (clearTimeout(t), reject(e)));
  });
  if (code !== 0) throw new Error(`vite build failed (${code})\n${output}`);
}

/** SIGTERM, SIGKILL after 5 s, and never waits more than 10 s. */
async function kill(proc: ChildProcess): Promise<void> {
  if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((r) => proc.once("exit", r));
  proc.kill("SIGTERM");
  const t = setTimeout(() => proc.kill("SIGKILL"), 5000);
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  clearTimeout(t);
}
