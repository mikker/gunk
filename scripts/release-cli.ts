#!/usr/bin/env bun
// Builds the `gunk` CLI as standalone binaries and publishes them to R2, where
// the Worker serves them (/install.sh, /cli/latest.json, /cli/<version>/<file>).
//
//   bun run release:cli --domain example.com    # the server's R2 bucket on Cloudflare
//   bun run release:cli --local --origin http://127.0.0.1:8787 [--persist-to DIR]   # wrangler's local R2 (what `bun run dev` reads)
//   bun run release:cli --domain example.com --dry-run   # build and hash only
//
// Options:
//   --origin URL       the server the binaries are for, baked in as their release origin (required:
//                      --origin, GUNK_PUBLIC_ORIGIN, or https://<domain> from --domain or GUNK_DOMAIN)
//   --version X        default: packages/cli/package.json
//   --platforms a,b    default: all of CLI_PLATFORMS (darwin-arm64,darwin-x64,linux-x64,linux-arm64)
//   --out DIR          where the binaries go (default packages/cli/dist/release/<version>)
//   --force            republish a version that already exists
//
// Uploads, in order: the binaries, cli/<version>/manifest.json, then
// cli/latest.json last (skipped if the published latest is newer). Remote
// uploads use CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID, from the environment
// or ~/.config/gunk/cloudflare.env.
// GUNK_CLOUDFLARE_AUTH=oauth uses Wrangler’s login instead of the token.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type CliFile,
  type CliManifest,
  CLI_LATEST_KEY,
  CLI_MANIFEST_FILE,
  CLI_PLATFORMS,
  CLI_VERSION_RE,
  cliBinaryName,
  cliKey,
  parseCliManifest,
} from "../packages/shared/src/cli";
import { compareVersions, currentPlatform } from "../packages/cli/src/update";
import { loadCloudflareEnv, readBaseConfig, ROOT, SERVER_DIR } from "./deploy-lib";

const CLI_DIR = join(ROOT, "packages/cli");

/** Bun's compile target per platform. x64 uses the baseline build, which runs on CPUs without AVX2. */
const BUN_TARGETS: Record<string, string> = {
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64-baseline",
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
};

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    origin: { type: "string" },
    domain: { type: "string" },
    platforms: { type: "string" },
    out: { type: "string" },
    local: { type: "boolean" },
    "persist-to": { type: "string" },
    force: { type: "boolean" },
    "dry-run": { type: "boolean" },
  },
});

const pkg = (await Bun.file(join(CLI_DIR, "package.json")).json()) as { version: string };
const version = values.version ?? pkg.version;
if (!CLI_VERSION_RE.test(version)) die(`not a release version: ${version}`);
const domain = values.domain || process.env.GUNK_DOMAIN;
const origin = (values.origin || process.env.GUNK_PUBLIC_ORIGIN || (domain && `https://${domain}`) ||
  die("name the server these builds are for: --domain gunk.example.com or --origin https://gunk.example.com")).replace(/\/+$/, "");
if (!/^https?:\/\/[^/]+$/.test(origin)) die(`--origin must be an origin like https://gunk.example.com, got ${origin}`);
const platforms = values.platforms ? values.platforms.split(",").map((p) => p.trim()) : [...CLI_PLATFORMS];
for (const p of platforms) if (!BUN_TARGETS[p]) die(`unknown platform ${p} (known: ${CLI_PLATFORMS.join(", ")})`);
const outDir = values.out ?? join(CLI_DIR, "dist/release", version);
const local = values.local === true;
const dryRun = values["dry-run"] === true;
if (values["persist-to"] && !local) die("--persist-to needs --local");

const bucket = (((await readBaseConfig()).r2_buckets ?? []) as { binding: string; bucket_name: string }[]).find((b) => b.binding === "FILES")?.bucket_name;
if (!bucket) die("no FILES bucket in packages/server/wrangler.jsonc");
const where = local ? ["--local", ...(values["persist-to"] ? ["--persist-to", values["persist-to"]] : [])] : ["--remote"];
if (!local && !dryRun) await loadCloudflareEnv().catch((e: Error) => die(e.message));

console.log(`Releasing gunk ${version} for ${platforms.join(", ")} (origin ${origin}) to ${local ? "local" : "remote"} R2 bucket ${bucket}${dryRun ? " (dry run)" : ""}`);

// 1. Refuse to republish.
if (!dryRun && !values.force) {
  const existing = await getObject(cliKey(version, CLI_MANIFEST_FILE));
  if (existing !== null) die(`gunk ${version} is already published: bump packages/cli/package.json, or pass --force`);
}

// 2. Build and hash.
await mkdir(outDir, { recursive: true });
const files: Record<string, CliFile> = {};
const paths: Record<string, string> = {};
for (const platform of platforms) {
  const name = cliBinaryName(platform);
  const out = join(outDir, name);
  await run([
    "bun", "build", "src/main.ts", "--compile", "--minify", "--sourcemap=none",
    `--target=${BUN_TARGETS[platform]}`,
    "--define", `__GUNK_VERSION__=${JSON.stringify(version)}`,
    "--define", `__GUNK_ORIGIN__=${JSON.stringify(origin)}`,
    "--outfile", out,
  ], CLI_DIR);
  const bytes = await Bun.file(out).bytes();
  files[platform] = { key: cliKey(version, name), sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), size: bytes.length };
  paths[platform] = out;
  console.log(`  ${name}  ${(bytes.length / 1e6).toFixed(1)} MB  sha256 ${files[platform].sha256}`);
}

// The build for this machine must run and know its version.
const host = currentPlatform();
if (host && paths[host]) {
  const said = (await Bun.$`${paths[host]} --version`.env({ ...process.env, GUNK_NO_UPDATE_NOTICE: "1" }).text()).trim();
  if (said !== version) die(`the ${host} build says it's ${JSON.stringify(said)}, not ${version}`);
}

const manifest: CliManifest = parseCliManifest({ version, publishedAt: new Date().toISOString(), files });
const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
await Bun.write(join(outDir, CLI_MANIFEST_FILE), manifestJson);
if (dryRun) {
  console.log(`\nDry run: built into ${outDir}; nothing uploaded.`);
  process.exit(0);
}

// 3. Upload: binaries, this version's manifest, then latest.json.
for (const platform of platforms) {
  await putObject(files[platform]!.key, paths[platform]!, "application/octet-stream", "public, max-age=31536000, immutable");
}
await putObject(cliKey(version, CLI_MANIFEST_FILE), join(outDir, CLI_MANIFEST_FILE), "application/json", "public, max-age=31536000, immutable");

const current = await getObject(CLI_LATEST_KEY);
let currentVersion: string | null = null;
try {
  currentVersion = current === null ? null : parseCliManifest(JSON.parse(current)).version;
} catch {
  currentVersion = null; // unreadable: replace it
}
if (currentVersion && compareVersions(currentVersion, version) > 0) {
  console.log(`\nLeft ${CLI_LATEST_KEY} at ${currentVersion}, which is newer than ${version}.`);
} else {
  await putObject(CLI_LATEST_KEY, join(outDir, CLI_MANIFEST_FILE), "application/json", "no-cache");
}

console.log(`\nPublished gunk ${version}.\n  curl -fsSL ${origin}/install.sh | bash\n  gunk update`);

// ---------------------------------------------------------------------------

function wrangler(): string {
  return join(SERVER_DIR, "node_modules/.bin/wrangler");
}

async function putObject(key: string, file: string, contentType: string, cacheControl: string): Promise<void> {
  await run([wrangler(), "r2", "object", "put", `${bucket}/${key}`, "--file", file, "--content-type", contentType, "--cache-control", cacheControl, ...where], SERVER_DIR);
}

/** An object's text, or null when it doesn't exist. */
async function getObject(key: string): Promise<string | null> {
  const p = Bun.spawn([wrangler(), "r2", "object", "get", `${bucket}/${key}`, "--pipe", ...where], {
    cwd: SERVER_DIR,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1" },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code === 0) return stdout;
  if (/specified key does not exist|NoSuchKey/i.test(stdout + stderr)) return null;
  die(`wrangler r2 object get ${key} failed (${code})\n${stderr}`);
}

async function run(cmd: string[], cwd: string): Promise<void> {
  const shown = cmd.map((a) => (a.startsWith(SERVER_DIR) ? a.slice(SERVER_DIR.length + 1) : a)).join(" ");
  console.log(`$ ${shown}`);
  const p = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit", env: { ...process.env, NO_COLOR: "1" } });
  const code = await p.exited;
  if (code !== 0) die(`${cmd[0]} exited with ${code}`);
}

function die(message: string): never {
  console.error(`release-cli: ${message}`);
  process.exit(1);
}
