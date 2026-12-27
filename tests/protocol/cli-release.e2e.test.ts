// CLI releases end to end: scripts/release-cli.ts publishes two real builds
// (for this machine only) to wrangler's local R2, a server boots on that state,
// install.sh installs the older one into a temp folder, and `gunk update`
// moves it to the newer one.
//
// Its own server, not run.ts's: the releases go into the R2 state before the
// server starts (wrangler only; workerd keeps R2 elsewhere, so it's skipped there).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtime, type Server, startServer } from "../lib/server";

const repo = join(import.meta.dir, "../..");
const OLD = "0.0.1-e2e.1";
const NEW = "0.0.1-e2e.2";
const host = { linux: "linux", darwin: "darwin" }[process.platform as string];
const arch = { x64: "x64", arm64: "arm64" }[process.arch as string];
const platform = host && arch ? `${host}-${arch}` : null;
const skip = runtime() !== "wrangler" || !platform;

let work: string;
let server: Server | null = null;
let base: string;

type Run = { code: number; stdout: string; stderr: string };

/** Runs a command with a hard timeout; never hangs the suite. */
async function sh(cmd: string[], opts: { env?: Record<string, string>; cwd?: string; timeoutMs?: number } = {}): Promise<Run> {
  const p = Bun.spawn(cmd, { cwd: opts.cwd ?? work, env: opts.env ?? (process.env as Record<string, string>), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(9), opts.timeoutMs ?? 60_000);
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, stdout, stderr };
}

function must(r: Run, what: string): Run {
  if (r.code !== 0) throw new Error(`${what} -> ${r.code}\n${r.stderr}\n${r.stdout}`);
  return r;
}

const get = (path: string, init?: RequestInit) => fetch(base + path, { signal: AbortSignal.timeout(30_000), redirect: "manual", ...init });

/** A clean environment for install.sh and the installed binary: no real HOME, config or PATH entries of ours. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: join(work, "home"),
    GUNK_CONFIG: join(work, "home/config.json"),
    SHELL: "/bin/bash",
    ...extra,
  };
}

beforeAll(async () => {
  if (skip) return;
  work = await mkdtemp(join(tmpdir(), "gunk-e2e-release-"));
  await mkdir(join(work, "home"), { recursive: true });
  const state = join(work, "state");
  for (const v of [OLD, NEW]) {
    must(
      await sh(
        ["bun", "scripts/release-cli.ts", "--local", "--persist-to", state, "--platforms", platform!, "--version", v, "--origin", "http://127.0.0.1:9", "--out", join(work, "out", v)],
        { cwd: repo, timeoutMs: 120_000 },
      ),
      `release ${v}`,
    );
  }
  // republishing is refused
  const again = await sh(["bun", "scripts/release-cli.ts", "--local", "--persist-to", state, "--platforms", platform!, "--version", NEW, "--origin", "http://127.0.0.1:9"], { cwd: repo });
  expect(again.code).toBe(1);
  expect(again.stderr).toContain(`gunk ${NEW} is already published`);

  server = await startServer({ state });
  base = server.base;
}, 240_000);

afterAll(async () => {
  await server?.stop();
  if (work) await rm(work, { recursive: true, force: true });
});

describe.skipIf(skip)("CLI releases", () => {
  test("install.sh, latest.json and the binaries are served", async () => {
    const script = await get("/install.sh");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await script.text()).toContain(`GUNK_ORIGIN='${base}'`);

    const latest = await get("/cli/latest.json");
    expect(latest.headers.get("cache-control")).toBe("no-cache");
    const manifest = (await latest.json()) as { version: string; files: Record<string, { key: string; sha256: string; size: number }> };
    expect(manifest.version).toBe(NEW);
    const file = manifest.files[platform!]!;
    expect(file.key).toBe(`cli/${NEW}/gunk-${platform}`);

    const bin = await get(`/${file.key}`);
    expect(bin.status).toBe(200);
    expect(bin.headers.get("content-type")).toBe("application/octet-stream");
    expect(bin.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const bytes = new Uint8Array(await bin.arrayBuffer());
    expect(bytes.length).toBe(file.size);
    expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(file.sha256);

    const pinned = (await (await get(`/cli/${OLD}/manifest.json`)).json()) as { version: string };
    expect(pinned.version).toBe(OLD);
  });

  test("paths outside cli/ are 404", async () => {
    // Sent raw (curl --path-as-is), since fetch() would resolve ".." itself.
    for (const p of [
      `/cli/${NEW}/..%2F..%2Flatest.json`,
      `/cli/${NEW}/..%2f..%2fitems%2fx%2ffiles%2fa`,
      "/cli/%2e%2e/latest.json",
      "/cli/%2E%2E/%2E%2E/items/x",
      `/cli/${NEW}/%2e%2e%2f%2e%2e%2fitems`,
      `/cli/${NEW}/gunk-${platform}%00`,
      `/cli/${NEW}/../../items/x/files/a`,
      "/cli/latest.json/..",
      `/cli/${NEW}/./gunk-${platform}/`,
      "/cli/../items/x",
      "/cli/x/y/z",
      "/cli/latest.json.bak",
      `/cli/${NEW}/gunk-${platform}.sh`,
    ]) {
      const r = await sh(["curl", "-s", "--path-as-is", "-o", "/dev/null", "-w", "%{http_code}", base + p]);
      expect([p, r.stdout]).toEqual([p, "404"]);
    }
  });

  test("install.sh installs a pinned version, then the latest, under sh and bash", async () => {
    const script = join(work, "install.sh");
    await Bun.write(script, await (await get("/install.sh")).text());
    const dir = join(work, "bin");

    const pinned = must(await sh(["sh", script], { env: cleanEnv({ GUNK_INSTALL_DIR: dir, GUNK_VERSION: OLD }) }), "install.sh (pinned)");
    expect(pinned.stdout).toContain(`Installed gunk ${OLD} to ${dir}/gunk`);
    expect(pinned.stdout).toContain(`${dir} is not on your PATH`);
    expect(pinned.stdout).toContain(`gunk login ${base}`);
    expect((await sh([join(dir, "gunk"), "--version"], { env: cleanEnv() })).stdout.trim()).toBe(OLD);
    expect(await readdir(dir)).toEqual(["gunk"]);

    // piped into bash, as documented; the folder is on PATH this time
    const latestDir = join(work, "bin-latest");
    const piped = must(
      await sh(["bash", "-c", `curl -fsSL ${base}/install.sh | bash`], { env: cleanEnv({ GUNK_INSTALL_DIR: latestDir, PATH: `${latestDir}:/usr/local/bin:/usr/bin:/bin` }) }),
      "curl | bash",
    );
    expect(piped.stdout).toContain(`Installed gunk ${NEW}`);
    expect(piped.stdout).not.toContain("not on your PATH");
    expect((await sh([join(latestDir, "gunk"), "--version"], { env: cleanEnv() })).stdout.trim()).toBe(NEW);
  });

  test("install.sh fails clearly", async () => {
    const script = join(work, "install.sh");
    const shim = join(work, "shim");
    await mkdir(shim, { recursive: true });
    await Bun.write(join(shim, "uname"), '#!/bin/sh\n[ "$1" = -s ] && echo FreeBSD || echo amd64\n');
    await chmod(join(shim, "uname"), 0o755);
    const freebsd = await sh(["sh", script], { env: cleanEnv({ GUNK_INSTALL_DIR: join(work, "never"), PATH: `${shim}:/usr/local/bin:/usr/bin:/bin` }) });
    expect(freebsd.code).toBe(1);
    expect(freebsd.stderr).toContain("unsupported OS: FreeBSD");

    const missing = await sh(["sh", script], { env: cleanEnv({ GUNK_INSTALL_DIR: join(work, "never"), GUNK_VERSION: "9.9.9" }) });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("download failed");
    const bad = await sh(["sh", script], { env: cleanEnv({ GUNK_INSTALL_DIR: join(work, "never"), GUNK_VERSION: "1.0;rm" }) });
    expect(bad.stderr).toContain("bad GUNK_VERSION");
    expect(await Bun.file(join(work, "never/gunk")).exists()).toBe(false);
  });

  test("gunk update moves an installed build to the latest", async () => {
    const gunk = join(work, "bin/gunk");
    // The default server is where releases come from (not the origin baked in at build time).
    await Bun.write(join(work, "home/config.json"), JSON.stringify({ default: "local", servers: { local: { url: base, token: "gk_unused" } } }));
    const env = cleanEnv();

    const check = must(await sh([gunk, "update", "--check", "--json"], { env }), "update --check");
    expect(JSON.parse(check.stdout)).toMatchObject({ current: OLD, latest: NEW, updateAvailable: true, updated: false, origin: base });
    expect((await sh([gunk, "--version"], { env })).stdout.trim()).toBe(OLD);

    const updated = must(await sh([gunk, "update", "--json"], { env, timeoutMs: 120_000 }), "update");
    expect(JSON.parse(updated.stdout)).toMatchObject({ current: OLD, latest: NEW, updated: true, path: gunk });
    expect((await sh([gunk, "--version"], { env })).stdout.trim()).toBe(NEW);
    expect((await sh([gunk, "version"], { env })).stdout.trim()).toBe(NEW);
    expect(await readdir(join(work, "bin"))).toEqual(["gunk"]); // no .old or temp file left

    const again = must(await sh([gunk, "update"], { env }), "update again");
    expect(again.stdout).toContain(`gunk ${NEW} is up to date`);

    // a pinned version, even an older one
    const down = must(await sh([gunk, "update", "--version", OLD, "--json"], { env, timeoutMs: 120_000 }), "update --version");
    expect(JSON.parse(down.stdout)).toMatchObject({ updated: true, latest: OLD });
    expect((await sh([gunk, "--version"], { env })).stdout.trim()).toBe(OLD);

    const none = await sh([gunk, "update", "--version", "9.9.9", "--json"], { env });
    expect(none.code).toBe(1);
    expect(JSON.parse(none.stderr).error.message).toContain("no release 9.9.9");
  });
});
