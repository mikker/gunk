// ~/.config/toilet/config.json: named servers and a default.
//
//   { "default": "gunk.work",
//     "servers": { "gunk.work": { "url": "https://gunk.work", "token": "ts_…" } } }
//
// TOILET_CONFIG overrides the path (tests use it); XDG_CONFIG_HOME is honoured.
// TOILET_URL and TOILET_TOKEN override the resolved server.

import { chmod, mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ServerEntry = { url: string; token: string };

export type Config = {
  default?: string;
  servers: Record<string, ServerEntry>;
};

export type Env = Record<string, string | undefined>;

export function configPath(env: Env = process.env): string {
  if (env.TOILET_CONFIG) return env.TOILET_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return join(base, "toilet", "config.json");
}

export async function loadConfig(path: string): Promise<Config> {
  const f = Bun.file(path);
  if (!(await f.exists())) return { servers: {} };
  let raw: unknown;
  try {
    raw = await f.json();
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  return normalizeConfig(raw, path);
}

export function normalizeConfig(raw: unknown, path = "config"): Config {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${path}: expected an object`);
  const o = raw as Record<string, unknown>;
  const servers: Record<string, ServerEntry> = {};
  const rs = o.servers;
  if (rs !== undefined) {
    if (typeof rs !== "object" || rs === null || Array.isArray(rs)) throw new Error(`${path}: "servers" must be an object`);
    for (const [name, v] of Object.entries(rs as Record<string, unknown>)) {
      const s = v as Partial<ServerEntry> | null;
      if (!s || typeof s.url !== "string" || typeof s.token !== "string") throw new Error(`${path}: server "${name}" needs url and token`);
      servers[name] = { url: s.url, token: s.token };
    }
  }
  const def = typeof o.default === "string" ? o.default : undefined;
  return def ? { default: def, servers } : { servers };
}

/** Writes atomically with mode 0600 (it holds tokens). */
export async function saveConfig(path: string, config: Config): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await Bun.write(tmp, JSON.stringify(config, null, 2) + "\n");
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

/** "https://gunk.work/" -> "https://gunk.work". Throws on anything but http(s). */
export function normalizeUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new Error(`not a URL: ${input}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`not an http(s) URL: ${input}`);
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.protocol}//${u.host}${path}`;
}

/** A server name for a URL: its host (with port). */
export function defaultServerName(url: string): string {
  return new URL(url).host;
}

/** Adds or replaces a server. The first one, or one added with makeDefault, becomes the default. */
export function addServer(config: Config, name: string, entry: ServerEntry, makeDefault = false): Config {
  const servers = { ...config.servers, [name]: entry };
  const def = makeDefault || !config.default || !config.servers[config.default] ? name : config.default;
  return { default: def, servers };
}

export type Resolved = { name: string | null; url: string; token: string };

/**
 * The server to talk to: `--server <name>` (or a URL), else the default; then
 * TOILET_URL / TOILET_TOKEN override. With TOILET_URL alone, the token of a
 * configured server at that URL is used.
 */
export function resolveServer(config: Config, opts: { server?: string; env?: Env } = {}): Resolved {
  const env = opts.env ?? process.env;
  let name: string | null = null;
  let entry: ServerEntry | undefined;
  if (opts.server) {
    entry = config.servers[opts.server];
    if (entry) name = opts.server;
    else {
      const url = safeNormalize(opts.server);
      const found = url ? Object.entries(config.servers).find(([, s]) => s.url === url) : undefined;
      if (!found) throw new Error(`no server named "${opts.server}" (see \`toilet login\`)`);
      [name, entry] = found;
    }
  } else if (env.TOILET_URL) {
    const url = normalizeUrl(env.TOILET_URL);
    const found = Object.entries(config.servers).find(([, s]) => s.url === url);
    if (found) [name, entry] = found;
    else entry = { url, token: "" };
  } else if (config.default) {
    entry = config.servers[config.default];
    if (entry) name = config.default;
  }
  const url = env.TOILET_URL ? normalizeUrl(env.TOILET_URL) : entry?.url;
  const token = env.TOILET_TOKEN || entry?.token;
  if (!url) throw new Error("not logged in: run `toilet login <url>`, or set TOILET_URL and TOILET_TOKEN");
  if (!token) throw new Error(`no token for ${url}: run \`toilet login ${url}\`, or set TOILET_TOKEN`);
  return { name, url, token };
}

function safeNormalize(s: string): string | null {
  try {
    return normalizeUrl(s);
  } catch {
    return null;
  }
}
