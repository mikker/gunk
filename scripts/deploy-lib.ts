// Shared by the deploy scripts (Cloudflare, celld, workerd): the deploy target,
// its secrets file, and the deploy-time copy of packages/server/wrangler.jsonc.

import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { LIMIT_VARS, parseByteSize } from "../packages/server/src/limits";
import { WORDS } from "./words";

export const ROOT = join(import.meta.dir, "..");
export const SERVER_DIR = join(ROOT, "packages/server");
export const CONFIG_DIR = join(homedir(), ".config/gunk");

/** Cloudflare only. The secondary never participates in choosing the secrets file. */
export function cloudflareDomains(domain: string, origin: string, secondary?: string) {
  const routes = [{ pattern: domain, custom_domain: true }];
  const vars: Record<string, string> = { PUBLIC_ORIGIN: origin };
  if (secondary) {
    const host = secondary.toLowerCase();
    const labels = host.split(".");
    if (host.length > 253 || labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        !/[a-z]/.test(labels.at(-1)!) || URL.parse(`https://${host}`)?.hostname !== host ||
        host === domain.toLowerCase() || host === new URL(origin).hostname) {
      throw new Error("GUNK_SECONDARY_DOMAIN must be a distinct bare hostname");
    }
    routes.push({ pattern: host, custom_domain: true });
    vars.SECONDARY_ORIGIN = `https://${host}`;
  }
  return { routes, vars };
}

export type Target = { domain: string; origin: string; secretsFile: string; dryRun: boolean; rest: string[] };

/** --domain / GUNK_DOMAIN (default gunk.work), --origin / GUNK_PUBLIC_ORIGIN (default https://<domain>). */
export function readTarget(extra: Record<string, { type: "string" | "boolean" }> = {}): Target & { values: Record<string, unknown> } {
  const { values, positionals } = parseArgs({
    options: {
      domain: { type: "string" },
      origin: { type: "string" },
      "secrets-file": { type: "string" },
      "dry-run": { type: "boolean" },
      ...extra,
    },
    allowPositionals: true,
  });
  const domain = (values.domain as string | undefined) ?? process.env.GUNK_DOMAIN ?? "gunk.work";
  const origin = ((values.origin as string | undefined) ?? process.env.GUNK_PUBLIC_ORIGIN ?? `https://${domain}`).replace(/\/+$/, "");
  const secretsFile =
    (values["secrets-file"] as string | undefined) ?? process.env.GUNK_SECRETS_FILE ?? join(CONFIG_DIR, `${domain}.secrets`);
  return { domain, origin, secretsFile, dryRun: values["dry-run"] === true, rest: positionals, values };
}

export type Secrets = {
  OWNER_PASSWORD: string;
  BOOTSTRAP_TOKEN: string;
  SIGNING_KEY: string;
  AGENT_KEY_SECRET: string;
  GITHUB_CLIENT_SECRET?: string;
};
const SECRET_KEYS = ["OWNER_PASSWORD", "BOOTSTRAP_TOKEN", "SIGNING_KEY", "AGENT_KEY_SECRET"] as const;

/**
 * Reads KEY=value lines from `path`, generates any secret that's missing, and
 * writes the file back (mode 0600). A line `OWNER_PASSWORD=` (present, empty)
 * means the legacy owner password is deliberately off (PLAN-AUTH §2.5): it is
 * kept empty, never regenerated. GITHUB_CLIENT_SECRET is passed through from
 * the environment or the file, never generated.
 */
export async function ensureSecrets(path: string): Promise<Secrets> {
  const file = Bun.file(path);
  const existing = (await file.exists()) ? parseEnv(await file.text()) : {};
  const generators: Record<(typeof SECRET_KEYS)[number], () => string> = {
    OWNER_PASSWORD: passphrase,
    BOOTSTRAP_TOKEN: () => `gk_${b64url(32)}`, // the API token shape: gk_ + 43 base64url chars
    SIGNING_KEY: () => b64url(32),
    AGENT_KEY_SECRET: () => b64url(32),
  };
  const missing = SECRET_KEYS.filter((k) => (k === "OWNER_PASSWORD" ? !(k in existing) : !existing[k]));
  for (const k of missing) existing[k] = generators[k]();
  if (missing.length > 0) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await Bun.write(path, Object.entries(existing).map(([k, v]) => `${k}=${v}\n`).join(""));
    console.log(`Generated ${missing.join(", ")} in ${path}`);
  }
  await chmod(path, 0o600);
  if (!existing.OWNER_PASSWORD) console.log("OWNER_PASSWORD is empty: the legacy owner password is off.");
  const githubSecret = process.env.GITHUB_CLIENT_SECRET || existing.GITHUB_CLIENT_SECRET;
  return {
    OWNER_PASSWORD: existing.OWNER_PASSWORD!,
    BOOTSTRAP_TOKEN: existing.BOOTSTRAP_TOKEN!,
    SIGNING_KEY: existing.SIGNING_KEY!,
    AGENT_KEY_SECRET: existing.AGENT_KEY_SECRET!,
    ...(githubSecret ? { GITHUB_CLIENT_SECRET: githubSecret } : {}),
  };
}

/** The GitHub OAuth vars (not secret; PLAN-AUTH §2.3, §6), each from the environment, else the secrets file. */
export const GITHUB_VARS = ["GITHUB_CLIENT_ID", "GITHUB_BASE_URL", "GITHUB_API_URL"] as const;

/**
 * GITHUB_CLIENT_ID, GITHUB_BASE_URL and GITHUB_API_URL to deploy as vars. A
 * client ID without a GITHUB_CLIENT_SECRET (or the reverse) stops the deploy:
 * the sign-in button would show and then fail.
 */
export async function githubVars(secretsFile: string, secrets: Secrets): Promise<Record<string, string>> {
  const file = Bun.file(secretsFile);
  const saved = (await file.exists()) ? parseEnv(await file.text()) : {};
  const out: Record<string, string> = {};
  for (const name of GITHUB_VARS) {
    const value = process.env[name] || saved[name];
    if (!value) continue;
    if (name !== "GITHUB_CLIENT_ID" && !/^https?:\/\/[^/]+/.test(value)) throw new Error(`${name} must be a URL like https://github.example.com`);
    out[name] = value;
  }
  if (!!out.GITHUB_CLIENT_ID !== !!secrets.GITHUB_CLIENT_SECRET) {
    throw new Error("GitHub sign-in needs both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET (environment or secrets file)");
  }
  if (out.GITHUB_CLIENT_ID) console.log(`GitHub sign-in: client ${out.GITHUB_CLIENT_ID}${out.GITHUB_BASE_URL ? ` at ${out.GITHUB_BASE_URL}` : ""}`);
  return out;
}

/**
 * The storage limit vars (MAX_FILE_BYTES, …; packages/server/src/limits.ts) to
 * deploy: each from the environment, else from the secrets file, so a redeploy
 * keeps them. Invalid values stop the deploy here rather than fall back at
 * runtime.
 */
export async function limitVars(secretsFile: string): Promise<Record<string, string>> {
  const file = Bun.file(secretsFile);
  const saved = (await file.exists()) ? parseEnv(await file.text()) : {};
  const out: Record<string, string> = {};
  for (const name of Object.keys(LIMIT_VARS)) {
    const value = process.env[name] || saved[name];
    if (!value) continue;
    try {
      parseByteSize(value);
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`);
    }
    out[name] = value;
    const warning = limitWarning(name, parseByteSize(value));
    if (warning) console.warn(`warning: ${warning}`);
  }
  if (Object.keys(out).length > 0) console.log(`Storage limits: ${Object.entries(out).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  return out;
}

/** Below this, a limit is almost certainly a unit typo ("1K" for "1MB"). */
const SUSPICIOUSLY_SMALL = 1024;
/** data and the body live in the Durable Object's SQLite and are sent whole to clients: past this they hurt. */
const LARGE_IN_DO = 100 * 1024 * 1024;

/** A warning for a valid but likely mistaken storage limit, else null. Deploys go on either way. */
export function limitWarning(name: string, bytes: number): string | null {
  if (bytes < SUSPICIOUSLY_SMALL) return `${name}=${bytes} bytes is under 1 KiB: almost nothing will fit. Did you mean a size like 1MB?`;
  if ((name === "MAX_DATA_BYTES" || name === "MAX_BODY_BYTES") && bytes > LARGE_IN_DO) {
    return `${name} is over 100 MB: data and bodies live in the Durable Object's SQLite and go to every client whole, so they get slow well before that.`;
  }
  return null;
}

/** Prepare the environment inherited by Wrangler for deploys and remote CLI releases. */
export async function loadCloudflareEnv(env: Record<string, string | undefined> = process.env): Promise<{ accountId: string }> {
  async function saved(): Promise<Record<string, string>> {
    const file = Bun.file(env.GUNK_CLOUDFLARE_ENV ?? join(CONFIG_DIR, "cloudflare.env"));
    return (await file.exists()) ? parseEnv(await file.text()) : {};
  }

  if (env.GUNK_CLOUDFLARE_AUTH === "oauth") {
    // API credentials take precedence over Wrangler's stored login.
    delete env.CLOUDFLARE_API_TOKEN;
    delete env.CLOUDFLARE_API_KEY;
    delete env.CF_API_TOKEN;
    delete env.CF_API_KEY;
    const accountId = env.CLOUDFLARE_ACCOUNT_ID || (await saved()).CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID (or put it in ~/.config/gunk/cloudflare.env)");
    env.CLOUDFLARE_ACCOUNT_ID = accountId;
    return { accountId };
  }

  if (!env.CLOUDFLARE_API_TOKEN) Object.assign(env, await saved());
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId || !env.CLOUDFLARE_API_TOKEN) {
    throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (or put them in ~/.config/gunk/cloudflare.env)");
  }
  return { accountId };
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

/** packages/server/wrangler.jsonc as an object. */
export async function readBaseConfig(): Promise<Record<string, unknown>> {
  return Bun.JSONC.parse(await Bun.file(join(SERVER_DIR, "wrangler.jsonc")).text()) as Record<string, unknown>;
}

/**
 * Writes a deploy-time config beside wrangler.jsonc (so its relative paths
 * still resolve), mode 0600 because it may hold secrets. Git-ignored:
 * packages/server/wrangler.deploy.*.json.
 */
export async function writeDeployConfig(kind: string, config: Record<string, unknown>): Promise<string> {
  const path = join(SERVER_DIR, `wrangler.deploy.${kind}.json`);
  await Bun.write(path, `${JSON.stringify(config, null, 2)}\n`);
  await chmod(path, 0o600);
  return path;
}

export async function run(cmd: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<void> {
  console.log(`$ ${cmd.join(" ")}`);
  const proc = Bun.spawn(cmd, { cwd: opts.cwd ?? ROOT, stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, ...opts.env } });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}`);
}

export function buildWeb(): Promise<void> {
  return run(["bun", "run", "--cwd", "packages/web", "build"]);
}

function b64url(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

/** Five random words and a number: memorable, about 50 bits. */
function passphrase(): string {
  const pick = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0]! % n;
  return [...Array.from({ length: 5 }, () => WORDS[pick(WORDS.length)]!), String(10 + pick(90))].join("-");
}

/** Check the deployed bindings, not just the Worker name (which can exist in another account). */
export async function requireProductionWorker(accountId: string, token: string, request: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  const response = await request(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/gunk/settings`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Cannot verify existing gunk Worker (HTTP ${response.status})`);
  const { success, result } = await response.json() as {
    success: boolean;
    result?: { bindings?: { type: string; name: string; text?: string }[] };
  };
  const bindings = result?.bindings;
  if (success !== true || !Array.isArray(bindings) ||
      !bindings.some(b => b.type === "plain_text" && b.name === "PUBLIC_ORIGIN" && b.text === "https://gunk.work") ||
      !["SIGNING_KEY", "BOOTSTRAP_TOKEN"].every(name => bindings.some(b => b.type === "secret_text" && b.name === name))) {
    throw new Error("Cannot verify gunk.work origin and required secrets on existing gunk Worker");
  }
}
