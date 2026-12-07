import { type ApiTokenRecord, isTeamId } from "@gunk/shared";
import { bool, str, UsageError } from "../args";
import { resolveTeam } from "../access";
import type { Client } from "../client";
import type { Command, Ctx } from "../context";
import { relTime, table } from "../format";

const SCOPES = ["ro", "rw", "admin"];

export const tokens: Command = {
  name: "tokens",
  usage: "[ls [--all]] | create <name> [--scope ro|rw|admin] [--team <team>] [--ttl 90d] | rm <id-or-name>",
  summary: "List, create or revoke API tokens",
  help:
    "A token acts as you (scope rw by default; ro only reads; admin only works while you're an admin). With --team it's\n" +
    "a team service token instead: it acts in that team only and its items belong to the team (team owners and admins).\n" +
    "The token is printed once. --all (admins) lists everyone's tokens.",
  flags: { all: { type: "boolean" }, scope: { type: "string" }, team: { type: "string" }, ttl: { type: "string" } },
  args: [0, 2],
  async run(ctx) {
    const [sub = "ls", arg] = ctx.args.positionals;
    const client = await ctx.client();
    switch (sub) {
      case "ls":
      case "list":
        if (arg !== undefined) throw new UsageError("usage: gunk tokens [ls] [--all]");
        return list(ctx, client);
      case "create":
        if (arg === undefined) throw new UsageError("usage: gunk tokens create <name> [--scope ro|rw|admin] [--team <team>] [--ttl 90d]");
        return create(ctx, client, arg);
      case "rm":
      case "revoke":
        if (arg === undefined) throw new UsageError("usage: gunk tokens rm <id-or-name>");
        return remove(ctx, client, arg);
      default:
        throw new UsageError(`unknown tokens command "${sub}" (ls, create, rm)`);
    }
  },
};

async function fetchTokens(client: Client, all: boolean): Promise<ApiTokenRecord[]> {
  const r = await client.json<{ tokens: ApiTokenRecord[] } | ApiTokenRecord[]>("GET", "/api/tokens", { query: { all: all ? 1 : undefined } });
  return Array.isArray(r) ? r : r.tokens;
}

async function list(ctx: Ctx, client: Client): Promise<void> {
  const list = await fetchTokens(client, bool(ctx.args, "all"));
  ctx.result({ tokens: list }, () =>
    list.length === 0
      ? "No tokens."
      : table(
          list.map((t) => [
            t.id,
            t.name,
            t.scope,
            t.teamId ? `team ${t.teamId}` : (t.userId ?? ""),
            t.expiresAt ? `expires ${relTime(t.expiresAt)}` : "",
            t.lastUsedAt ? `used ${relTime(t.lastUsedAt)}` : "never used",
          ]),
          ["ID", "NAME", "SCOPE", "FOR", "EXPIRES", "LAST USED"],
        ),
  );
}

async function create(ctx: Ctx, client: Client, name: string): Promise<void> {
  const input: Record<string, unknown> = { name };
  const scope = str(ctx.args, "scope");
  if (scope !== undefined) {
    if (!SCOPES.includes(scope)) throw new UsageError("--scope must be ro, rw or admin");
    input.scope = scope;
  }
  const teamRef = str(ctx.args, "team");
  if (teamRef) input.teamId = isTeamId(teamRef) ? teamRef : (await resolveTeam(client, teamRef)).id;
  const ttl = str(ctx.args, "ttl");
  if (ttl) input.ttl = ttl;
  const r = await client.json<{ token: string; record?: ApiTokenRecord }>("POST", "/api/tokens", { json: input });
  ctx.result(r, () => [
    r.token,
    `(token "${name}"${r.record ? `, ${r.record.scope}` : ""}${teamRef ? ` for team ${teamRef}` : ""}: shown once, store it now${r.record ? `; \`gunk tokens rm ${r.record.id}\` revokes it` : ""})`,
  ]);
}

async function remove(ctx: Ctx, client: Client, ref: string): Promise<void> {
  let id = ref;
  if (!ref.startsWith("tok_")) {
    const found = (await fetchTokens(client, bool(ctx.args, "all"))).filter((t) => t.name === ref);
    if (found.length === 0) throw new UsageError(`no token named "${ref}" (gunk tokens lists them)`);
    if (found.length > 1) throw new UsageError(`more than one token is named "${ref}": use its ID`);
    id = found[0]!.id;
  }
  await client.request("DELETE", `/api/tokens/${encodeURIComponent(id)}`);
  ctx.result({ revoked: id }, () => `Revoked ${id}${id !== ref ? ` (${ref})` : ""}.`);
}
