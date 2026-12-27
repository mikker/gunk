// ~/.config/gunk/config.json: named servers and a default.
//
//   { "default": "gunk.example.com",
//     "servers": { "gunk.example.com": { "url": "https://gunk.example.com", "token": "gk_…", "defaultTeam": "design" } } }
//
// GUNK_CONFIG overrides the path (tests use it); XDG_CONFIG_HOME is honoured.
// GUNK_URL and GUNK_TOKEN override the resolved server.

import { chmod, mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** `defaultTeam`: the team slug (or ID) `new` and `push` file items in when no --team is given. */
export type ServerEntry = { url: string; token: string; defaultTeam?: string };

export type Config = {
  default?: string;
  servers: Record<string, ServerEntry>;
};

export type Env = Record<string, string | undefined>;

export function configPath(env: Env = process.env): string {
  if (env.GUNK_CONFIG) return env.GUNK_CONFIG;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return join(base, "gunk", "config.json");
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
      if (s.defaultTeam !== undefined && typeof s.defaultTeam !== "string") throw new Error(`${path}: server "${name}": "defaultTeam" must be a string`);
      servers[name] = s.defaultTeam ? { url: s.url, token: s.token, defaultTeam: s.defaultTeam } : { url: s.url, token: s.token };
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

/** "https://gunk.example.com/" -> "https://gunk.example.com". Throws on anything but http(s). */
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

/**
 * Adds or replaces a server. The first one, or one added with makeDefault, becomes the default.
 * Logging in again to the same URL keeps its defaultTeam unless `entry` sets one.
 */
export function addServer(config: Config, name: string, entry: ServerEntry, makeDefault = false): Config {
  const prev = config.servers[name];
  const keep = prev && prev.url === entry.url && prev.defaultTeam && entry.defaultTeam === undefined ? { defaultTeam: prev.defaultTeam } : {};
  const servers = { ...config.servers, [name]: { ...entry, ...keep } };
  const def = makeDefault || !config.default || !config.servers[config.default] ? name : config.default;
  return { default: def, servers };
}

export type Resolved = { name: string | null; url: string; token: string; defaultTeam?: string };

/**
 * The server to talk to.
 *
 * - `--server <name>` (or a configured server's URL): that server's URL and
 *   token; GUNK_URL and GUNK_TOKEN are ignored, so its token never goes
 *   anywhere else.
 * - Else GUNK_URL: with GUNK_TOKEN, both; alone, only if a configured
 *   server has that URL (its token), else an error.
 * - Else the default server, with GUNK_TOKEN overriding its token.
 */
export function resolveServer(config: Config, opts: { server?: string; env?: Env } = {}): Resolved {
  const env = opts.env ?? process.env;
  if (opts.server) {
    const named = config.servers[opts.server];
    if (named) return checked(opts.server, named.url, named.token, named.defaultTeam);
    const url = safeNormalize(opts.server);
    const found = url ? Object.entries(config.servers).find(([, s]) => s.url === url) : undefined;
    if (!found) throw new Error(`no server named "${opts.server}" (see \`gunk login\`)`);
    return checked(found[0], found[1].url, found[1].token, found[1].defaultTeam);
  }
  if (env.GUNK_URL) {
    const url = normalizeUrl(env.GUNK_URL);
    if (env.GUNK_TOKEN) {
      const found = Object.entries(config.servers).find(([, s]) => s.url === url);
      return checked(found?.[0] ?? null, url, env.GUNK_TOKEN, found?.[1].defaultTeam);
    }
    const found = Object.entries(config.servers).find(([, s]) => s.url === url);
    if (!found) throw new Error(`no token for ${url}: set GUNK_TOKEN too, or run \`gunk login ${url}\``);
    return checked(found[0], url, found[1].token, found[1].defaultTeam);
  }
  const def = config.default ? config.servers[config.default] : undefined;
  if (!def) {
    if (env.GUNK_TOKEN) throw new Error("GUNK_TOKEN is set but no server is: set GUNK_URL too, or run `gunk login <url>`");
    throw new Error("not logged in: run `gunk login <url>`, or set GUNK_URL and GUNK_TOKEN");
  }
  return checked(config.default!, def.url, env.GUNK_TOKEN || def.token, def.defaultTeam);
}

function checked(name: string | null, url: string, token: string, defaultTeam?: string): Resolved {
  if (!token) throw new Error(`no token for ${url}: run \`gunk login ${url}\`, or set GUNK_TOKEN`);
  return defaultTeam ? { name, url, token, defaultTeam } : { name, url, token };
}

function safeNormalize(s: string): string | null {
  try {
    return normalizeUrl(s);
  } catch {
    return null;
  }
}
