import { type InviteRecord, isTeamId } from "@gunk/shared";
import { bool, str, UsageError } from "../args";
import { resolveTeam } from "../access";
import type { Client } from "../client";
import type { Command, Ctx } from "../context";
import { relTime, table } from "../format";

export const invite: Command = {
  name: "invite",
  usage: "create [<email>] [--team <team> [--team-owner]] [--admin] [--ttl 7d] | ls | rm <invite-id>",
  summary: "Invite someone (prints a link to send them), list open invites, or revoke one",
  help:
    "Nothing is emailed: send the link yourself. It works once; with an email, only for that address. `gunk invite <email>`\n" +
    "is short for `gunk invite create <email>`. Admins invite anyone; a team's owners invite members to their team.",
  flags: {
    team: { type: "string" },
    "team-owner": { type: "boolean" },
    admin: { type: "boolean" },
    ttl: { type: "string" },
  },
  args: [0, 2],
  async run(ctx) {
    const [first, second] = ctx.args.positionals;
    const client = await ctx.client();
    if (first === undefined || first === "ls" || first === "list") {
      if (second !== undefined) throw new UsageError("usage: gunk invite ls");
      return list(ctx, client);
    }
    if (first === "rm" || first === "revoke") {
      if (second === undefined) throw new UsageError("usage: gunk invite rm <invite-id>");
      await client.request("DELETE", `/api/invites/${encodeURIComponent(second)}`);
      ctx.result({ revoked: second }, () => `Revoked ${second}: its link no longer works.`);
      return;
    }
    if (first === "create") return create(ctx, client, second);
    if (first.includes("@") && second === undefined) return create(ctx, client, first);
    throw new UsageError(`unknown invite command "${first}" (create, ls, rm)`);
  },
};

async function create(ctx: Ctx, client: Client, email: string | undefined): Promise<void> {
  const teamRef = str(ctx.args, "team");
  if (bool(ctx.args, "team-owner") && !teamRef) throw new UsageError("--team-owner needs --team");
  const input: Record<string, unknown> = { role: bool(ctx.args, "admin") ? "admin" : "member" };
  if (email !== undefined) input.email = email;
  if (teamRef) {
    input.teamId = isTeamId(teamRef) ? teamRef : (await resolveTeam(client, teamRef)).id;
    input.teamRole = bool(ctx.args, "team-owner") ? "owner" : "member";
  }
  const ttl = str(ctx.args, "ttl");
  if (ttl) input.ttl = ttl;
  const r = await client.json<{ invite: InviteRecord; url: string }>("POST", "/api/invites", { json: input });
  ctx.result(r, () => [
    `Invite for ${email ?? "anyone with the link"}${input.role === "admin" ? " (admin)" : ""}${teamRef ? `, joining ${teamRef}` : ""}; expires ${relTime(r.invite.expiresAt)}.`,
    `Send them: ${r.url}`,
    "(shown once; `gunk invite rm " + r.invite.id + "` revokes it)",
  ]);
}

async function list(ctx: Ctx, client: Client): Promise<void> {
  const r = await client.json<{ invites: InviteRecord[] } | InviteRecord[]>("GET", "/api/invites");
  const invites = Array.isArray(r) ? r : r.invites;
  ctx.result({ invites }, () => {
    if (invites.length === 0) return "No invites.";
    const now = Date.now();
    return table(
      invites.map((i) => [
        i.id,
        i.kind === "reset" ? `reset ${i.userId ?? ""}` : (i.email ?? "anyone"),
        i.role,
        i.teamId ? `${i.teamId} (${i.teamRole ?? "member"})` : "",
        i.usedAt ? `used ${relTime(i.usedAt)}` : Date.parse(i.expiresAt) < now ? "expired" : `expires ${relTime(i.expiresAt)}`,
      ]),
      ["ID", "FOR", "ROLE", "TEAM", "STATUS"],
    );
  });
}
