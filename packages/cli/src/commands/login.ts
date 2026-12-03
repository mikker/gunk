import { hostname } from "node:os";
import { bool, str, UsageError } from "../args";
import { ApiError, Client } from "../client";
import { addServer, defaultServerName, loadConfig, normalizeUrl, saveConfig } from "../config";
import type { Command, Ctx } from "../context";
import { table } from "../format";
import { readHidden } from "../prompt";

type Session = { authenticated: boolean; actor?: string; scope?: string; via?: string };

export const login: Command = {
  name: "login",
  usage: "[<url>] [--token-stdin|--token <tok>|--password-stdin] [--name <name>] [--default]",
  summary: "Add a server (password or API token); with no URL, list servers",
  help:
    "With an existing API token, prefer --token-stdin (e.g. `toilet login <url> --token-stdin < token.txt`) over --token,\n" +
    "which leaves the token in shell history and the process list. Without either, asks for the owner password (or reads\n" +
    "it with --password-stdin) and mints an API token.\n" +
    "The first server becomes the default. TOILET_URL and TOILET_TOKEN override the config.",
  flags: {
    token: { type: "string" },
    "token-stdin": { type: "boolean" },
    name: { type: "string" },
    default: { type: "boolean" },
    "password-stdin": { type: "boolean" },
    scope: { type: "string" },
  },
  args: [0, 1],
  async run(ctx) {
    const [rawUrl] = ctx.args.positionals;
    if (!rawUrl) return listServers(ctx);

    const url = normalizeUrl(rawUrl);
    const name = str(ctx.args, "name") ?? defaultServerName(url);
    const given = ["token", "token-stdin", "password-stdin"].filter((f) => ctx.args.flags[f] !== undefined);
    if (given.length > 1) throw new UsageError(`use only one of ${given.map((f) => `--${f}`).join(", ")}`);
    let token = bool(ctx.args, "token-stdin") ? (await ctx.readStdin()).trim() : str(ctx.args, "token");
    if (token === "") throw new UsageError("--token-stdin read an empty token");
    let minted: string | null = null;
    if (!token) {
      const scope = str(ctx.args, "scope") ?? "admin";
      if (!["admin", "rw", "ro"].includes(scope)) throw new UsageError("--scope must be admin, rw or ro");
      const password = bool(ctx.args, "password-stdin")
        ? (await ctx.readStdin()).replace(/\r?\n$/, "")
        : (ctx.env.TOILET_PASSWORD ?? (await readHidden(`Owner password for ${url}: `)));
      const r = await mintToken(url, password, scope);
      token = r.token;
      minted = r.name;
    }

    const session = await new Client(url, token).json<Session>("GET", "/api/session");
    if (!session.authenticated) throw new ApiError(401, "unauthorized", "the server didn't accept that token");

    const path = ctx.configPath;
    const config = addServer(await loadConfig(path), name, { url, token }, bool(ctx.args, "default"));
    await saveConfig(path, config);
    const isDefault = config.default === name;
    ctx.result({ name, url, actor: session.actor, scope: session.scope, default: isDefault, tokenName: minted, config: path }, () => [
      `Logged in to ${url} as ${session.actor} (${session.scope})${minted ? `, with a new token "${minted}"` : ""}.`,
      `Saved as "${name}"${isDefault ? " (default)" : ""} in ${path}.`,
    ]);
  },
};

async function listServers(ctx: Ctx): Promise<void> {
  const config = await loadConfig(ctx.configPath);
  const servers = Object.entries(config.servers).map(([name, s]) => ({ name, url: s.url, default: name === config.default }));
  ctx.result({ default: config.default ?? null, servers, config: ctx.configPath }, () =>
    servers.length === 0
      ? "No servers yet: run `toilet login <url>`."
      : table(servers.map((s) => [s.default ? "*" : " ", s.name, s.url])),
  );
}

/** Logs in with the owner password, then creates an API token with the session cookie. */
async function mintToken(url: string, password: string, scope: string): Promise<{ token: string; name: string }> {
  const anon = new Client(url, null);
  const res = await anon.request("POST", "/api/session", { json: { password } });
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error("the server didn't set a session cookie");
  const host = hostname().replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40) || "host";
  const name = `cli-${host}-${crypto.randomUUID().slice(0, 6)}`;
  // Cookie-authenticated /api writes need a same-origin Origin (the server can't tell us apart from a browser).
  const r = await anon.json<{ token: string }>("POST", "/api/tokens", {
    json: { name, scope },
    headers: { Cookie: cookie, Origin: new URL(url).origin, "Sec-Fetch-Site": "same-origin" },
  });
  return { token: r.token, name };
}
