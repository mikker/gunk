// People, teams and access flags (PLAN-AUTH §4.3), shared by new, push, share, ls,
// teams, invite and tokens.
//
//   --team <slug-or-id>                     file the item in a team (default: the server's defaultTeam)
//   --team-access none|read|write           what the team's members get
//   --org-access none|read|write (--org)    what everyone in the org gets
//   --private                               no team, no org access (ignores defaultTeam)
//   --owner <email-or-id> | --to-team       hand the item to a person, or to its team (share only)

import { isTeamId, isUserId, type MemberAccess, normalizeEmail, type TeamRecord, type UserRecord } from "@gunk/shared";
import { bool, type FlagSpec, type ParsedArgs, str, UsageError } from "./args";
import { ApiError, type Client } from "./client";
import type { Ctx } from "./context";

export const MEMBER_ACCESS = ["none", "read", "write"] as const satisfies readonly MemberAccess[];

/** The flags every command that sets item access takes. */
export const ACCESS_FLAGS: FlagSpec = {
  team: { type: "string" },
  "team-access": { type: "string" },
  "org-access": { type: "string" },
  org: { type: "string" },
};

export const ACCESS_HELP =
  "--team files it in a team (default: `gunk config team`), whose members get --team-access (default write). --org-access\n" +
  "read|write opens it to everyone in the org. --private: only you (and admins), ignoring the default team.";

export function memberAccess(v: string | undefined, flag: string): MemberAccess | undefined {
  if (v === undefined) return undefined;
  if (!(MEMBER_ACCESS as readonly string[]).includes(v)) throw new UsageError(`${flag} must be none, read or write`);
  return v as MemberAccess;
}

/** --org-access, or its short form --org (not both). */
export function orgAccessFlag(a: ParsedArgs): MemberAccess | undefined {
  const long = str(a, "org-access");
  const short = str(a, "org");
  if (long !== undefined && short !== undefined) throw new UsageError("use --org-access or --org, not both");
  return long !== undefined ? memberAccess(long, "--org-access") : memberAccess(short, "--org");
}

// ---------------------------------------------------------------------------
// Lookups

/** A team, by slug or ID (GET /api/teams/:team takes either). */
export async function resolveTeam(client: Client, ref: string): Promise<TeamRecord> {
  try {
    const r = await client.json<{ team?: TeamRecord } & Partial<TeamRecord>>("GET", `/api/teams/${encodeURIComponent(ref)}`);
    const team = r.team ?? (r as TeamRecord);
    if (!team || typeof team.id !== "string") throw new Error(`the server sent no team for "${ref}"`);
    return team;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      e.message = `no team "${ref}"`;
      e.hint = "`gunk teams --all` lists them";
    }
    throw e;
  }
}

export type Person = Pick<UserRecord, "id" | "name" | "email"> & Partial<Pick<UserRecord, "role" | "status">>;

/** Every user the caller may see: GET /api/users. */
export async function listUsers(client: Client): Promise<Person[]> {
  const r = await client.json<{ users?: Person[]; members?: Person[] } | Person[]>("GET", "/api/users");
  return Array.isArray(r) ? r : (r.users ?? r.members ?? []);
}

/** A user ID from an ID (used as is), an email, or an exact display name. */
export async function resolveUser(client: Client, ref: string): Promise<Person> {
  if (isUserId(ref)) return { id: ref, name: ref, email: null };
  const users = await listUsers(client);
  if (ref.includes("@")) {
    const email = normalizeEmail(ref);
    const u = users.find((x) => x.email !== null && normalizeEmail(x.email) === email);
    if (!u) throw new ApiError(404, "not_found", `no user with email ${email}`, undefined, "`gunk invite create <email>` invites them");
    return u;
  }
  const named = users.filter((x) => x.name === ref);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new UsageError(`more than one user is called "${ref}": use their email`);
  throw new ApiError(404, "not_found", `no user "${ref}" (give an email or a usr_… ID)`);
}

// ---------------------------------------------------------------------------
// Access inputs

/** POST /api/items fields from --team (or the default team), --team-access, --org-access and --private. */
export async function createAccessInput(ctx: Ctx, client: Client): Promise<Record<string, unknown>> {
  const priv = bool(ctx.args, "private");
  const teamFlag = str(ctx.args, "team");
  const teamAccess = memberAccess(str(ctx.args, "team-access"), "--team-access");
  const orgAccess = orgAccessFlag(ctx.args);
  if (priv) {
    if (teamFlag !== undefined || teamAccess || orgAccess) throw new UsageError("--private can't go with --team, --team-access or --org-access");
    return { teamAccess: "none", orgAccess: "none" };
  }
  const teamRef = teamFlag ?? (await ctx.server()).defaultTeam;
  if (teamAccess && !teamRef) throw new UsageError("--team-access needs --team (or a default team: `gunk config team <slug>`)");
  const out: Record<string, unknown> = {};
  if (teamRef) {
    out.teamId = isTeamId(teamRef) ? teamRef : (await resolveTeam(client, teamRef)).id;
    if (teamAccess) out.teamAccess = teamAccess;
  }
  if (orgAccess) out.orgAccess = orgAccess;
  return out;
}

/** POST /api/items/:id/share fields: --team, --no-team, --team-access, --org-access, --owner, --to-team. */
export async function shareAccessInput(ctx: Ctx, client: Client): Promise<Record<string, unknown>> {
  const teamFlag = str(ctx.args, "team");
  const noTeam = bool(ctx.args, "no-team");
  const owner = str(ctx.args, "owner");
  const toTeam = bool(ctx.args, "to-team");
  if (teamFlag !== undefined && noTeam) throw new UsageError("use --team or --no-team, not both");
  if (owner !== undefined && toTeam) throw new UsageError("use --owner or --to-team, not both");
  if (noTeam && toTeam) throw new UsageError("--to-team needs a team; it can't go with --no-team");
  const out: Record<string, unknown> = {};
  if (teamFlag !== undefined) out.teamId = isTeamId(teamFlag) ? teamFlag : (await resolveTeam(client, teamFlag)).id;
  if (noTeam) out.teamId = null;
  const teamAccess = memberAccess(str(ctx.args, "team-access"), "--team-access");
  if (teamAccess) out.teamAccess = teamAccess;
  const orgAccess = orgAccessFlag(ctx.args);
  if (orgAccess) out.orgAccess = orgAccess;
  if (owner !== undefined) out.ownerId = (await resolveUser(client, owner)).id;
  if (toTeam) out.ownerId = null;
  return out;
}

// ---------------------------------------------------------------------------
// Display

export type AccessFields = {
  linkAccess: string;
  ownerId?: string | null;
  teamId?: string | null;
  teamAccess?: string;
  orgAccess?: string;
  teamSlug?: string | null;
  ownerName?: string | null;
};

/** Who can reach an item beyond its owner: "org:read team:write link:read", or "private". */
export function audience(m: AccessFields): string {
  const parts: string[] = [];
  if (m.orgAccess && m.orgAccess !== "none") parts.push(`org:${m.orgAccess}`);
  if (m.teamId && m.teamAccess && m.teamAccess !== "none") parts.push(`team:${m.teamAccess}`);
  if (m.linkAccess !== "none") parts.push(`link:${m.linkAccess}`);
  return parts.length ? parts.join(" ") : "private";
}

/** The OWNER column: the owner's name, or "team" for a team-owned item. */
export function ownerLabel(m: AccessFields): string {
  if (m.ownerId === null) return "(team)";
  return m.ownerName ?? m.ownerId ?? "";
}
