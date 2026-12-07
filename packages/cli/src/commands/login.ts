import { hostname } from "node:os";
import type { TokenScope } from "@gunk/shared";
import { bool, str, UsageError } from "../args";
import { checkOpenUrl, launchBrowser } from "../browser";
import { ApiError, Client } from "../client";
import { addServer, defaultServerName, loadConfig, normalizeUrl, saveConfig } from "../config";
import type { Command, Ctx } from "../context";
import { pollDevice, startDevice } from "../device";
import { table } from "../format";
import { readHidden } from "../prompt";
import { getSession, who } from "../session";

const SCOPES = ["admin", "rw", "ro"] as const;

export const login: Command = {
  name: "login",
  usage: "[<url>] [--token-stdin|--token <tok>|--password-stdin [--email <email>]] [--scope rw|ro|admin] [--name <name>] [--default] [--no-browser]",
  summary: "Add a server (browser approval, API token or password); with no URL, list servers",
  help:
    "By default prints a code and a link, opens the browser, and waits until you approve the login there (it then saves a\n" +
    "new API token). With an existing API token, prefer --token-stdin (e.g. `gunk login <url> --token-stdin < token.txt`)\n" +
    "over --token, which leaves it in shell history and the process list. --password-stdin (or GUNK_PASSWORD) logs in with\n" +
    "a password: yours with --email, else the owner password. --scope picks the new token's scope (password: admin for\n" +
    "the owner, else rw; browser: rw, admin only for admins).\n" +
    "The first server becomes the default. GUNK_URL and GUNK_TOKEN override the config.",
  flags: {
    token: { type: "string" },
    "token-stdin": { type: "boolean" },
    name: { type: "string" },
    default: { type: "boolean" },
    "password-stdin": { type: "boolean" },
    email: { type: "string" },
    scope: { type: "string" },
    "no-browser": { type: "boolean" },
  },
  args: [0, 1],
  async run(ctx) {
    const [rawUrl] = ctx.args.positionals;
    if (!rawUrl) return listServers(ctx);

    const url = normalizeUrl(rawUrl);
    const name = str(ctx.args, "name") ?? defaultServerName(url);
    const given = ["token", "token-stdin", "password-stdin"].filter((f) => ctx.args.flags[f] !== undefined);
    if (given.length > 1) throw new UsageError(`use only one of ${given.map((f) => `--${f}`).join(", ")}`);
    const scopeArg = str(ctx.args, "scope");
    if (scopeArg !== undefined && !(SCOPES as readonly string[]).includes(scopeArg)) throw new UsageError("--scope must be admin, rw or ro");
    const scope = scopeArg as TokenScope | undefined;
    const email = str(ctx.args, "email");
    let token = bool(ctx.args, "token-stdin") ? (await ctx.readStdin()).trim() : str(ctx.args, "token");
    if (token === "") throw new UsageError("--token-stdin read an empty token");
    if (token !== undefined && (email !== undefined || scope !== undefined)) throw new UsageError("--email and --scope are for a new token, not with --token");

    let minted: string | null = null;
    let method: "token" | "password" | "device" = "token";
    if (!token) {
      const viaPassword = bool(ctx.args, "password-stdin") || ctx.env.GUNK_PASSWORD !== undefined || email !== undefined;
      let r: { token: string; name: string | null } | null = null;
      if (!viaPassword) {
        r = await deviceLogin(ctx, url, scope);
        method = "device";
      }
      if (!r) {
        const password = bool(ctx.args, "password-stdin")
          ? (await ctx.readStdin()).replace(/\r?\n$/, "")
          : (ctx.env.GUNK_PASSWORD ?? (await readHidden(email ? `Password for ${email} on ${url}: ` : `Owner password for ${url}: `)));
        r = await passwordLogin(url, { email, password, scope: scope ?? (email ? "rw" : "admin") });
        method = "password";
      }
      token = r.token;
      minted = r.name;
    }

    const session = await getSession(new Client(url, token));
    if (!session.authenticated) throw new ApiError(401, "unauthorized", "the server didn't accept that token");

    const path = ctx.configPath;
    const config = addServer(await loadConfig(path), name, { url, token }, bool(ctx.args, "default"));
    await saveConfig(path, config);
    const isDefault = config.default === name;
    ctx.result(
      {
        name,
        url,
        method,
        actor: session.actor,
        user: session.user,
        admin: session.admin,
        scope: session.scope,
        default: isDefault,
        tokenName: minted,
        config: path,
      },
      () => [
        `Logged in to ${url} as ${who(session)} (${session.scope ?? "?"})${minted ? `, with a new token "${minted}"` : ""}.`,
        `Saved as "${name}"${isDefault ? " (default)" : ""} in ${path}.`,
      ],
    );
  },
};

async function listServers(ctx: Ctx): Promise<void> {
  const config = await loadConfig(ctx.configPath);
  const servers = Object.entries(config.servers).map(([name, s]) => ({
    name,
    url: s.url,
    default: name === config.default,
    defaultTeam: s.defaultTeam ?? null,
  }));
  ctx.result({ default: config.default ?? null, servers, config: ctx.configPath }, () =>
    servers.length === 0
      ? "No servers yet: run `gunk login <url>`."
      : table(servers.map((s) => [s.default ? "*" : " ", s.name, s.url, s.defaultTeam ? `team: ${s.defaultTeam}` : ""])),
  );
}

/** "gunk cli on mbp": the name the approval page shows and the new token gets. */
export function clientName(host = hostname()): string {
  const h = host.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 40) || "host";
  return `gunk cli on ${h}`;
}

/**
 * The device flow. Null when the server doesn't offer it (a server from before
 * PLAN-AUTH: 404 or 501), so the caller falls back to the owner password.
 */
async function deviceLogin(ctx: Ctx, url: string, scope: TokenScope | undefined): Promise<{ token: string; name: string } | null> {
  const anon = new Client(url, null);
  const name = clientName();
  let start;
  try {
    start = await startDevice(anon, name, scope);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
      ctx.io.stderr("This server has no browser login; asking for the owner password instead.\n");
      return null;
    }
    throw e;
  }
  ctx.io.stderr(`To log in, open ${start.verificationUrl}\nand check that it shows the code ${start.userCode}.\nWaiting for approval… (Ctrl-C to cancel)\n`);
  if (ctx.io.isTTY && !bool(ctx.args, "no-browser")) {
    const opened = await launchBrowser(checkOpenUrl(start.verificationUrl, url), ctx.env.GUNK_BROWSER).catch(() => false);
    if (!opened) ctx.io.stderr("(couldn't start a browser: open the link yourself)\n");
  }
  const r = await pollDevice(anon, start);
  return { token: r.token, name };
}

/**
 * Logs in with a password (yours with an email, else the owner password, via
 * the POST /api/session alias), then creates an API token with the session cookie.
 */
async function passwordLogin(url: string, o: { email?: string; password: string; scope: TokenScope }): Promise<{ token: string; name: string }> {
  const anon = new Client(url, null);
  const origin = new URL(url).origin;
  // Login and cookie-authenticated /api writes need a same-origin Origin (the server can't tell us from a browser).
  const sameOrigin = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  const res = o.email
    ? await anon.request("POST", "/api/auth/login", { json: { email: o.email, password: o.password }, headers: sameOrigin })
    : await anon.request("POST", "/api/session", { json: { password: o.password } });
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error("the server didn't set a session cookie");
  const name = `cli-${clientName().slice("gunk cli on ".length)}-${crypto.randomUUID().slice(0, 6)}`;
  const r = await anon.json<{ token: string }>("POST", "/api/tokens", {
    json: { name, scope: o.scope },
    headers: { Cookie: cookie, ...sameOrigin },
  });
  return { token: r.token, name };
}
