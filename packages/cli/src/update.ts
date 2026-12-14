// Self-update (`goop update`) and the daily "update available" notice: release
// manifests from <origin>/cli/…, version order, and swapping the binary.

import { type CliFile, type CliManifest, type CliPlatform, CLI_PLATFORMS, CLI_VERSION_RE, parseCliManifest } from "@goop/shared";
import { chmod, link, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** This machine as a release platform, or null if there's no build for it. */
export function currentPlatform(os: string = process.platform, arch: string = process.arch): CliPlatform | null {
  const o = os === "darwin" ? "darwin" : os === "linux" ? "linux" : null;
  const a = arch === "x64" || arch === "amd64" || arch === "x86_64" ? "x64" : arch === "arm64" || arch === "aarch64" ? "arm64" : null;
  if (!o || !a) return null;
  const p = `${o}-${a}`;
  return (CLI_PLATFORMS as readonly string[]).includes(p) ? (p as CliPlatform) : null;
}

/** Semver order: -1, 0 or 1. Prereleases sort before their release. Throws on a malformed version. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i]! < pb.core[i]! ? -1 : 1;
  if (!pa.pre.length || !pb.pre.length) return pa.pre.length === pb.pre.length ? 0 : pa.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function parseVersion(v: string): { core: number[]; pre: string[] } {
  if (!CLI_VERSION_RE.test(v)) throw new Error(`not a version: ${JSON.stringify(v)}`);
  const dash = v.indexOf("-");
  const core = (dash < 0 ? v : v.slice(0, dash)).split(".").map(Number);
  return { core, pre: dash < 0 ? [] : v.slice(dash + 1).split(".") };
}

/** "v1.2.3" or "1.2.3" -> "1.2.3"; throws on anything else. */
export function normalizeVersion(v: string): string {
  const s = v.trim().replace(/^v/, "");
  if (!CLI_VERSION_RE.test(s)) throw new Error(`not a version: ${JSON.stringify(v)}`);
  return s;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The manifest of `version`, or of the latest release. */
export async function fetchManifest(origin: string, version?: string, opts: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<CliManifest> {
  const url = `${origin}/cli/${version ? `${version}/manifest.json` : "latest.json"}`;
  const res = await get(url, opts.fetch ?? fetch, opts.timeoutMs ?? 15_000);
  if (res.status === 404) {
    await res.body?.cancel();
    throw new Error(version ? `no release ${version} at ${origin}` : `no releases at ${origin}`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url} answered ${res.status}`);
  }
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new Error(`${url} is not JSON`);
  }
  const m = parseCliManifest(raw);
  if (version && m.version !== version) throw new Error(`${url} is for ${m.version}, not ${version}`);
  return m;
}

async function get(url: string, f: Fetch, timeoutMs: number): Promise<Response> {
  try {
    return await f(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`can't reach ${url}: ${(e as Error).message}`);
  }
}

/** Downloads a release file and checks its size and sha256. */
export async function downloadVerified(origin: string, file: CliFile, opts: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<Uint8Array> {
  const url = `${origin}/${file.key}`;
  const res = await get(url, opts.fetch ?? fetch, opts.timeoutMs ?? 300_000);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url} answered ${res.status}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length !== file.size) throw new Error(`${url}: expected ${file.size} bytes, got ${bytes.length}`);
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (sha !== file.sha256) throw new Error(`${url}: sha256 mismatch (expected ${file.sha256}, got ${sha})`);
  return bytes;
}

/**
 * Puts `bytes` in place of the executable at `target`, atomically: writes a
 * temp file beside it, runs `check` on it (does the new binary start?), keeps
 * `<target>.old` as a hard link (or copy) to the old one, renames the temp file
 * over `target`, then removes `.old`. On any failure `target` is left as it was.
 */
export async function replaceExecutable(target: string, bytes: Uint8Array, check: (file: string) => Promise<void> = async () => {}): Promise<void> {
  const dir = dirname(target);
  const tmp = join(dir, `.${basename(target)}.update-${process.pid}`);
  const old = `${target}.old`;
  try {
    await writeFile(tmp, bytes, { mode: 0o755 });
    await chmod(tmp, 0o755);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new Error(`can't write to ${dir}: ${(e as Error).message}`);
  }
  try {
    await check(tmp);
    await rm(old, { force: true });
    await link(target, old).catch(() => Bun.write(old, Bun.file(target)));
    await rename(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true });
    await rm(old, { force: true });
    throw e;
  }
  await rm(old, { force: true });
}

/** Runs `<file> --version` and checks it prints `version`. */
export async function checkBinary(file: string, version: string): Promise<void> {
  let out = "";
  try {
    const p = Bun.spawn([file, "--version"], { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, GOOP_NO_UPDATE_NOTICE: "1" } });
    const timer = setTimeout(() => p.kill(9), 30_000);
    const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    clearTimeout(timer);
    out = stdout.trim();
    if (code !== 0) throw new Error(`exited with ${code}`);
  } catch (e) {
    throw new Error(`the downloaded goop doesn't run: ${(e as Error).message}`);
  }
  if (out !== version) throw new Error(`the downloaded goop says it's ${JSON.stringify(out)}, not ${version}`);
}
