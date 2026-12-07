import type { TeamMember, TeamRecord } from "@gunk/shared";
import { bool, str, UsageError } from "../args";
import { resolveTeam, resolveUser } from "../access";
import type { Client } from "../client";
import type { Command, Ctx } from "../context";
import { relTime, table } from "../format";
import { getSession, listTeams, type TeamRow } from "../session";

const SUBCOMMANDS = ["ls", "create", "members", "add", "rm"] as const;

export const teams: Command = {
  name: "teams",
  usage: "[ls [--all]] | create <slug> [--name <name>] | members <team> | add <team> <email> [--owner] | rm <team> <email>",
  summary: "List your teams; create one; list, add or remove its members",
  help:
    "<team> is a slug or ID; a person is an email, a usr_… ID or an exact name. `add` on an existing member changes\n" +
    "their role (--owner, or member without it). `rm` yourself to leave. Creating teams and changing members takes\n" +
    "an admin or one of the team's owners.",
  flags: { all: { type: "boolean" }, name: { type: "string" }, owner: { type: "boolean" } },
  args: [0, 3],
  async run(ctx) {
    const [sub = "ls", ...rest] = ctx.args.positionals;
    if (!(SUBCOMMANDS as readonly string[]).includes(sub)) throw new UsageError(`unknown teams command "${sub}" (${SUBCOMMANDS.join(", ")})`);
    const client = await ctx.client();
    switch (sub) {
      case "ls":
        need(rest, 0, "gunk teams [ls] [--all]");
        return list(ctx, client);
      case "create":
        need(rest, 1, "gunk teams create <slug> [--name <name>]");
        return create(ctx, client, rest[0]!);
      case "members":
        need(rest, 1, "gunk teams members <team>");
        return members(ctx, client, rest[0]!);
      case "add":
        need(rest, 2, "gunk teams add <team> <email> [--owner]");
        return add(ctx, client, rest[0]!, rest[1]!);
      case "rm":
        need(rest, 2, "gunk teams rm <team> <email>");
        return remove(ctx, client, rest[0]!, rest[1]!);
    }
  },
};

function need(rest: string[], n: number, usage: string): void {
  if (rest.length !== n) throw new UsageError(`usage: ${usage}`);
}

async function list(ctx: Ctx, client: Client): Promise<void> {
  const all = bool(ctx.args, "all");
  const [rows, session] = await Promise.all([listTeams(client), getSession(client)]);
  const mine = new Map(session.teams.map((t) => [t.id, t.role]));
  const teams = rows
    .map((t) => ({ ...t, role: mine.get(t.id) ?? t.role ?? null }))
    .filter((t) => all || mine.has(t.id) || (t.role !== null && t.role !== undefined));
  ctx.result({ teams }, () => {
    if (teams.length === 0) return all ? "No teams yet: `gunk teams create <slug>`." : "You're in no teams. (`gunk teams --all` lists every team.)";
    return table(
      teams.map((t) => [t.slug, t.name, t.role ?? "", t.archivedAt ? "archived" : "", t.id]),
      ["SLUG", "NAME", "ROLE", "", "ID"],
    );
  });
}

async function create(ctx: Ctx, client: Client, slug: string): Promise<void> {
  const name = str(ctx.args, "name") ?? slug;
  const r = await client.json<{ team?: TeamRecord } & Partial<TeamRecord>>("POST", "/api/teams", { json: { slug, name } });
  const team = r.team ?? (r as TeamRecord);
  ctx.result({ team }, () => `Created team ${team.slug} (${team.name}); you're its owner.`);
}

async function members(ctx: Ctx, client: Client, ref: string): Promise<void> {
  const r = await client.json<{ team: TeamRow; members: TeamMember[] }>("GET", `/api/teams/${encodeURIComponent(ref)}`);
  ctx.result(r, () => [
    `${r.team.name} (${r.team.slug})${r.team.archivedAt ? "  archived" : ""}`,
    r.members.length
      ? table(
          r.members.map((m) => [m.name, m.email ?? "", m.role, relTime(m.addedAt), m.userId]),
          ["NAME", "EMAIL", "ROLE", "ADDED", "ID"],
        )
      : "No members.",
  ]);
}

async function add(ctx: Ctx, client: Client, teamRef: string, userRef: string): Promise<void> {
  const [team, user] = await Promise.all([resolveTeam(client, teamRef), resolveUser(client, userRef)]);
  const role = bool(ctx.args, "owner") ? "owner" : "member";
  const r = await client.json<{ member?: TeamMember } & Partial<TeamMember>>("PUT", memberPath(team.id, user.id), { json: { role } });
  const member = r.member ?? (r as TeamMember);
  ctx.result({ team, member }, () => `${user.name === user.id ? userRef : user.name} is now ${role === "owner" ? "an owner" : "a member"} of ${team.slug}.`);
}

async function remove(ctx: Ctx, client: Client, teamRef: string, userRef: string): Promise<void> {
  const [team, user] = await Promise.all([resolveTeam(client, teamRef), resolveUser(client, userRef)]);
  await client.request("DELETE", memberPath(team.id, user.id));
  ctx.result({ team, removed: user.id }, () => `Removed ${user.name === user.id ? userRef : user.name} from ${team.slug}.`);
}

function memberPath(teamId: string, uid: string): string {
  return `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(uid)}`;
}
