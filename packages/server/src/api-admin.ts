// People and org administration (PLAN-AUTH §4.1): users, invites, teams,
// settings and API tokens. IndexDO keeps the data rules (last admin, last team
// owner, unique emails and slugs); this decides who may ask.
//
//   GET    /api/users                  admins: { users: UserRecord[] }; others: { users: [{ id, name, email, role, status }] }
//   PATCH  /api/users/:user            admin { name?, email?, role?, status?, revokeSessions? } -> { user }
//   POST   /api/users/:user/reset      admin -> 201 { invite, url }   (a 24 h password-reset link)
//   GET    /api/invites                admin: all open invites; a team owner: their teams' -> { invites }
//   POST   /api/invites                { email?, role?, team?, teamRole?, ttl? } -> 201 { invite, url }
//                                      admin; or a team owner, for their team, role member
//   DELETE /api/invites/:invite        admin, or an owner of the invite's team -> { revoked: true }
//   GET    /api/teams[?archived=1]     { teams }
//   POST   /api/teams                  { slug, name } -> 201 { team }   admin (or members, with membersCreateTeams)
//   GET    /api/teams/:team            { team, members }
//   PATCH  /api/teams/:team            team owner/admin { name?, slug?, archived? } -> { team }
//   PUT    /api/teams/:team/members/:user   team owner/admin { role } -> { member }
//   DELETE /api/teams/:team/members/:user   team owner/admin, or the member themself -> { removed: true }
//   GET    /api/settings | PATCH /api/settings   admin -> OrgSettings
//   GET    /api/tokens[?all=1]         own tokens and service tokens of teams you own; admin ?all=1: every one -> { tokens }
//   POST   /api/tokens                 { name, scope?, team?, ttl? } -> 201 { token, record }
//   DELETE /api/tokens/:id             own, team owner for team tokens, admin -> { deleted: true }

import {
  type ApiRoute,
  expiresAtFromTtl,
  GunkError,
  hashInviteSecret,
  type InviteRecord,
  isUserId,
  LIMITS,
  mintInvite,
  normalizeEmail,
  type OrgSettings,
  parseTtl,
  type Principal,
  type TeamRecord,
  type TeamRole,
  type TokenScope,
  type UserRole,
} from "@gunk/shared";
import { type Ctx, indexStub, json, readJsonObject, unwrap } from "./context";
import { type Authed, requireAdmin, requireUser } from "./principals";

type AdminRoute = Extract<
  ApiRoute,
  { name: `users.${string}` | `user.${string}` | `invites.${string}` | `invite.${string}` | `teams.${string}` | `team.${string}` | `settings.${string}` | `tokens.${string}` }
>;

export async function handleAdmin(route: AdminRoute, c: Ctx, a: Authed): Promise<Response> {
  const { p } = a;
  const index = indexStub(c.env);
  switch (route.name) {
    // Users
    case "users.list": {
      const users = await index.listUsers();
      if (p.admin && p.scope === "admin") return json({ users });
      return json({ users: users.map(({ id, name, email, role, status }) => ({ id, name, email, role, status })) });
    }
    case "user.patch": {
      requireAdmin(p);
      const b = await readJsonObject(c.request);
      const patch: Parameters<typeof index.updateUser>[1] = {};
      if (b.name !== undefined) patch.name = str(b.name, "name");
      if (b.email !== undefined) patch.email = b.email === null ? null : normalizeEmail(str(b.email, "email"));
      if (b.role !== undefined) patch.role = oneOf(b.role, ["admin", "member"] as const, "role");
      if (b.status !== undefined) patch.status = oneOf(b.status, ["active", "disabled"] as const, "status");
      if (b.revokeSessions !== undefined) patch.revokeSessions = b.revokeSessions === true;
      const user = unwrap(await index.updateUser(route.user, patch));
      c.state.principals.forget(route.user);
      return json({ user });
    }
    case "user.reset": {
      requireAdmin(p);
      if (!isUserId(route.user)) throw new GunkError("not_found", "no such user");
      return inviteResponse(c, {
        kind: "reset",
        email: null,
        userId: route.user,
        role: "member",
        teamId: null,
        teamRole: null,
        createdBy: p.uid ?? "",
        ttlMs: LIMITS.resetTtlMs,
      });
    }

    // Invites
    case "invites.list": {
      if (p.admin && p.scope === "admin") return json({ invites: await index.listInvites({}) });
      const owned = ownedTeams(p);
      if (owned.length === 0) throw new GunkError("forbidden", "only admins and team owners can see invites");
      const lists = await Promise.all(owned.map((teamId) => index.listInvites({ teamId })));
      return json({ invites: lists.flat() });
    }
    case "invites.create": {
      const uid = requireUser(p);
      const b = await readJsonObject(c.request);
      const email = b.email === undefined || b.email === null || b.email === "" ? null : normalizeEmail(str(b.email, "email"));
      const role: UserRole = b.role === undefined ? "member" : oneOf(b.role, ["admin", "member"] as const, "role");
      const teamRef = b.teamId ?? b.team;
      const team = teamRef === undefined || teamRef === null ? null : await liveTeam(c, str(teamRef, "team"));
      const teamRole: TeamRole | null = team ? (b.teamRole === undefined ? "member" : oneOf(b.teamRole, ["owner", "member"] as const, "teamRole")) : null;
      const isAdmin = p.admin && p.scope === "admin";
      if (!isAdmin) {
        if (!team || p.teams[team.id] !== "owner") throw new GunkError("forbidden", "only admins, or team owners for their team, can invite");
        if (role !== "member") throw new GunkError("forbidden", "only admins can invite admins");
      }
      let ttlMs: number = LIMITS.inviteTtlMs;
      if (b.ttl !== undefined) {
        const ms = typeof b.ttl === "string" ? parseTtl(b.ttl, 30 * 24 * 3600 * 1000) : null;
        if (ms === null) throw new GunkError("bad_request", "ttl must look like 2h, 7d or 4w (at most 30d)");
        ttlMs = ms;
      }
      return inviteResponse(c, { kind: "join", email, userId: null, role, teamId: team?.id ?? null, teamRole, createdBy: uid, ttlMs });
    }
    case "invite.delete": {
      const inv = await index.getInvite(route.invite);
      if (!inv) throw new GunkError("not_found", "no such invite");
      if (!(p.admin && p.scope === "admin") && !(inv.teamId && p.teams[inv.teamId] === "owner")) {
        throw new GunkError("forbidden", "only admins, or owners of the invite's team, can revoke it");
      }
      return json(unwrap(await index.revokeInvite(route.invite)));
    }

    // Teams
    case "teams.list":
      return json({ teams: await index.listTeams({ archived: c.url.searchParams.get("archived") === "1" }) });
    case "teams.create": {
      const uid = requireUser(p);
      if (!(p.admin && p.scope === "admin")) {
        const settings = await index.getSettings();
        if (!settings.membersCreateTeams) throw new GunkError("forbidden", "only admins can create teams");
      }
      const b = await readJsonObject(c.request);
      const team = unwrap(await index.createTeam({ slug: str(b.slug, "slug"), name: str(b.name ?? b.slug, "name"), ownerId: uid }));
      c.state.principals.forget(uid);
      return json({ team }, 201);
    }
    case "team.get":
      return json(unwrap(await index.getTeam(route.team)));
    case "team.patch": {
      const team = await teamFor(c, route.team);
      requireTeamOwner(p, team.id);
      const b = await readJsonObject(c.request);
      const patch: { name?: string; slug?: string; archived?: boolean } = {};
      if (b.name !== undefined) patch.name = str(b.name, "name");
      if (b.slug !== undefined) patch.slug = str(b.slug, "slug");
      if (b.archived !== undefined) {
        if (typeof b.archived !== "boolean") throw new GunkError("bad_request", "archived must be a boolean");
        patch.archived = b.archived;
      }
      const updated = unwrap(await index.updateTeam(team.id, patch));
      // Archiving stops the team's service tokens: at once here, within principalCacheMs elsewhere.
      if (patch.archived !== undefined) c.state.teams.forget(team.id);
      return json({ team: updated });
    }
    case "team.member": {
      const team = await teamFor(c, route.team);
      if (c.request.method === "DELETE") {
        if (route.user !== p.uid) requireTeamOwner(p, team.id);
        const r = unwrap(await index.removeMember(team.id, route.user));
        c.state.principals.forget(route.user);
        return json(r);
      }
      requireTeamOwner(p, team.id);
      const b = await readJsonObject(c.request);
      const role: TeamRole = b.role === undefined ? "member" : oneOf(b.role, ["owner", "member"] as const, "role");
      const member = unwrap(await index.setMember(team.id, route.user, role));
      c.state.principals.forget(route.user);
      return json({ member });
    }

    // Settings
    case "settings.get":
      requireAdmin(p);
      return json(await index.getSettings());
    case "settings.patch": {
      requireAdmin(p);
      const b = await readJsonObject(c.request);
      const keys: (keyof OrgSettings)[] = ["orgName", "signup", "allowedGithubOrgs", "allowedEmailDomains", "defaultOrgAccess", "membersCreateTeams"];
      const patch: Partial<OrgSettings> = {};
      for (const k of keys) if (b[k] !== undefined) (patch as Record<string, unknown>)[k] = b[k];
      return json(unwrap(await index.patchSettings(patch)));
    }

    // Tokens
    case "tokens.list": {
      const uid = requireUser(p);
      if (c.url.searchParams.get("all") === "1") {
        requireAdmin(p);
        return json({ tokens: await index.listTokens({ all: true }) });
      }
      return json({ tokens: await index.listTokens({ userId: uid, teamIds: ownedTeams(p) }) });
    }
    case "tokens.create": {
      const uid = requireUser(p);
      const b = await readJsonObject(c.request);
      if (typeof b.name !== "string") throw new GunkError("bad_request", "name is required");
      const scope: TokenScope = b.scope === undefined ? "rw" : oneOf(b.scope, ["admin", "rw", "ro"] as const, "scope");
      const teamRef = b.teamId ?? b.team;
      const team = teamRef === undefined || teamRef === null ? null : await liveTeam(c, str(teamRef, "team"));
      if (team) {
        requireTeamOwner(p, team.id);
        if (scope === "admin") throw new GunkError("bad_request", "a team token can't have admin scope");
      } else if (scope === "admin" && !(p.admin && p.scope === "admin")) {
        throw new GunkError("forbidden", "only admins can create admin tokens");
      }
      let expiresAt: string | null = null;
      if (b.ttl !== undefined && b.ttl !== null) {
        expiresAt = typeof b.ttl === "string" ? expiresAtFromTtl(b.ttl) : null;
        if (!expiresAt) throw new GunkError("bad_request", "ttl must look like 30m, 2h, 7d or 4w (at most 365d)");
      }
      const created = unwrap(
        await index.createToken({ name: b.name, scope, userId: team ? null : uid, teamId: team?.id ?? null, createdBy: uid, expiresAt }),
      );
      return json(created, 201);
    }
    case "tokens.delete": {
      const uid = requireUser(p);
      const record = await index.getToken(route.tokenId);
      const mine = record && (record.userId === uid || (record.teamId !== null && p.teams[record.teamId] === "owner"));
      if (!record || (!mine && !(p.admin && p.scope === "admin"))) throw new GunkError("not_found", "no such token");
      const r = unwrap(await index.deleteToken(route.tokenId));
      c.state.tokens.forget(route.tokenId);
      return json(r);
    }
  }
}

// ---------------------------------------------------------------------------

function ownedTeams(p: Principal): string[] {
  return Object.keys(p.teams).filter((t) => p.teams[t] === "owner");
}

function requireTeamOwner(p: Principal, teamId: string): void {
  if (p.admin && p.scope === "admin") return;
  if (p.uid !== null && p.teams[teamId] === "owner") return;
  throw new GunkError("forbidden", "only the team's owners (or an admin) can do this");
}

/** A team by ID or slug, archived or not. */
async function teamFor(c: Ctx, ref: string): Promise<TeamRecord> {
  return unwrap(await indexStub(c.env).getTeam(ref)).team;
}

/** A team by ID or slug that isn't archived (for creating things in it). */
export async function liveTeam(c: Ctx, ref: string): Promise<TeamRecord> {
  const team = await teamFor(c, ref);
  if (team.archivedAt) throw new GunkError("not_found", "no such team");
  return team;
}

async function inviteResponse(
  c: Ctx,
  i: Omit<InviteRecord, "id" | "createdAt" | "expiresAt" | "usedAt" | "usedBy"> & { ttlMs: number },
): Promise<Response> {
  const { id, secret, code } = mintInvite();
  const invite = unwrap(
    await indexStub(c.env).createInvite({
      id,
      secretHash: await hashInviteSecret(secret),
      kind: i.kind,
      email: i.email,
      userId: i.userId,
      role: i.role,
      teamId: i.teamId,
      teamRole: i.teamRole,
      createdBy: i.createdBy,
      expiresAt: new Date(Date.now() + i.ttlMs).toISOString(),
    }),
  );
  // The secret rides in the fragment, so it never reaches logs or a Referer. Shown once.
  return json({ invite, url: `${c.origin}/_/invite#${code}` }, 201);
}

function str(v: unknown, field: string): string {
  if (typeof v !== "string") throw new GunkError("bad_request", `${field} must be a string`);
  return v;
}

function oneOf<T extends string>(v: unknown, options: readonly T[], field: string): T {
  if (typeof v === "string" && (options as readonly string[]).includes(v)) return v as T;
  throw new GunkError("bad_request", `${field} must be ${options.map((o) => JSON.stringify(o)).join(" or ")}`);
}
