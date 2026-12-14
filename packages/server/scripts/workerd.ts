// Runs the server on self-hosted workerd (`workerd serve --experimental`).
// Shared by smoke.ts, dev-workerd.ts, scripts/deploy-workerd.ts and the e2e
// harness (tests/lib/server.ts), so node:* only: it runs under Bun and Node.
//
// workerd has no secret store and no .dev.vars: the secrets go into `vars` of
// a copy of wrangler.jsonc. The copy lives in its own folder, beside a symlink
// to src/ (its `main`) and the assets folder, so several servers can run at
// once without touching packages/server.

import { createRequire } from "node:module";
import { chmod, lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const SERVER_DIR = resolve(import.meta.dirname, "..");

/** What workerd prints once it serves. */
export const WORKERD_READY = /Listening on http/;

/**
 * The workerd binary: $WORKERD, else the one wrangler depends on (so its
 * version is pinned by bun.lock). Needs a workerd with `serve` and
 * r2_buckets under --experimental: 1.20261129 or newer.
 */
export function workerdBin(serverDir = SERVER_DIR): string {
  if (process.env.WORKERD) return process.env.WORKERD;
  const wrangler = createRequire(join(serverDir, "package.json")).resolve("wrangler/package.json");
  const pkg = createRequire(wrangler).resolve("workerd/package.json");
  return join(dirname(pkg), "bin/workerd");
}

/** Env for workerd: WORKERD_ESBUILD, the esbuild @goop/server depends on (workerd bundles `main` with it). */
export function workerdEnv(serverDir = SERVER_DIR): Record<string, string> {
  return { WORKERD_ESBUILD: join(serverDir, "node_modules/.bin/esbuild") };
}

/** packages/server/wrangler.jsonc as an object. */
export async function readServerConfig(serverDir = SERVER_DIR): Promise<Record<string, unknown>> {
  return JSON.parse(stripJsonComments(await readFile(join(serverDir, "wrangler.jsonc"), "utf8"))) as Record<string, unknown>;
}

/**
 * Creates `dir` (and missing parents) owner-only, mode 0700, and tightens it
 * if it already exists: a project holds the secrets, a data dir every item's
 * SQLite database and files.
 */
export async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

/**
 * Writes a workerd project into `dir`: wrangler.json (wrangler.jsonc plus
 * `vars`, mode 0600 since they may hold secrets), a symlink to src/ and,
 * unless `dir/public` exists already, a symlink to `assets` (default
 * packages/server/public). Returns the config's path.
 */
export async function writeWorkerdProject(
  dir: string,
  opts: { vars: Record<string, string>; assets?: string; serverDir?: string },
): Promise<string> {
  const serverDir = opts.serverDir ?? SERVER_DIR;
  await privateDir(dir);
  const base = await readServerConfig(serverDir);
  delete base.$schema; // its path is relative to packages/server
  const config = { ...base, vars: { ...(base.vars as Record<string, string> | undefined), ...opts.vars } };
  await link(join(serverDir, "src"), join(dir, "src"));
  await link(opts.assets ?? join(serverDir, "public"), join(dir, "public"));
  const path = join(dir, "wrangler.json");
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

/** `workerd serve --experimental` arguments for `config`, listening on `listen` (host:port). */
export function serveArgs(config: string, opts: { listen: string; dataDir: string; watch?: boolean }): string[] {
  return ["serve", "--experimental", config, "-s", `http=${opts.listen}`, "--data-dir", opts.dataDir, ...(opts.watch ? ["--watch"] : [])];
}

/** KEY=value lines, as in .dev.vars. */
export function parseDevVars(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

async function link(target: string, path: string): Promise<void> {
  const exists = await lstat(path).then(() => true, () => false);
  if (!exists) await symlink(target, path);
}

/** JSONC to JSON: drops // and /* *\/ comments outside strings, and trailing commas. */
export function stripJsonComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}
