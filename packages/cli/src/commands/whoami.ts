import { bool, UsageError } from "../args";
import { isTeamId } from "@gunk/shared";
import { resolveTeam } from "../access";
import { ApiError } from "../client";
import { loadConfig, saveConfig } from "../config";
import type { Command } from "../context";
import { getSession, who, withTeamNames } from "../session";

export const whoami: Command = {
  name: "whoami",
  usage: "",
  summary: "Show who you are on the server: user, role, teams, and the token's scope",
  flags: {},
  args: [0, 0],
  async run(ctx) {
    const server = await ctx.server();
    const client = await ctx.client();
    const s = await withTeamNames(client, await getSession(client));
    if (!s.authenticated) throw new ApiError(401, "unauthorized", `${server.url} doesn't accept this token`, undefined, `run \`gunk login ${server.url}\``);
    const out = { server: { name: server.name, url: server.url, defaultTeam: server.defaultTeam ?? null }, ...s };
    ctx.result(out, () => [
      `${who(s)}${s.admin ? "  (admin)" : ""}`,
      `id:      ${s.user.id}`,
      `server:  ${server.url}${server.name ? ` ("${server.name}")` : ""}`,
      `access:  ${s.scope ?? "?"}${s.via ? ` via ${s.via}` : ""}`,
      `teams:   ${s.teams.length ? s.teams.map((t) => `${t.slug ?? t.id} (${t.role})`).join(", ") : "none"}`,
      ...(server.defaultTeam ? [`default team: ${server.defaultTeam}`] : []),
    ]);
  },
};

export const config: Command = {
  name: "config",
  usage: "[team <slug> | team --unset]",
  summary: "Show this server's settings, or set the default team for `new` and `push`",
  help:
    "`gunk config team <slug>` files new items in that team unless --team or --private says otherwise.\n" +
    "Applies to the server in use (the default, or --server).",
  flags: { unset: { type: "boolean" } },
  args: [0, 2],
  async run(ctx) {
    const [key, value] = ctx.args.positionals;
    const server = await ctx.server();
    if (key === undefined) {
      ctx.result({ name: server.name, url: server.url, defaultTeam: server.defaultTeam ?? null, config: ctx.configPath }, () => [
        `server:       ${server.url}${server.name ? ` ("${server.name}")` : ""}`,
        `default team: ${server.defaultTeam ?? "none"}`,
      ]);
      return;
    }
    if (key !== "team") throw new UsageError(`unknown setting "${key}"; there's only "team"`);
    const unset = bool(ctx.args, "unset");
    if (unset === (value !== undefined)) throw new UsageError("usage: gunk config team <slug> | gunk config team --unset");
    if (!server.name) throw new UsageError(`${server.url} isn't a saved server: run \`gunk login ${server.url}\` first`);
    let slug: string | undefined;
    if (value !== undefined) {
      const team = await resolveTeam(await ctx.client(), value);
      slug = isTeamId(value) ? team.slug : value;
    }
    const path = ctx.configPath;
    const cfg = await loadConfig(path);
    const entry = cfg.servers[server.name];
    if (!entry) throw new UsageError(`no server named "${server.name}" in ${path}`);
    const { defaultTeam: _old, ...rest } = entry;
    cfg.servers[server.name] = slug ? { ...rest, defaultTeam: slug } : rest;
    await saveConfig(path, cfg);
    ctx.result({ name: server.name, defaultTeam: slug ?? null }, () =>
      slug ? `New items on "${server.name}" go to team ${slug} (--private or --team to override).` : `No default team on "${server.name}".`,
    );
  },
};
