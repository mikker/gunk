// IndexDO's people store (PLAN-AUTH §1.2): users, identities, teams and their
// members, invites, CLI device codes and org settings. Synchronous functions
// over IndexDO's SQLite; IndexDO calls each in one transaction, so a check and
// the write it guards happen in one turn.
//
// This is where the data rules live: unique emails and team slugs, at least
// one active admin, at least one owner per team. Who may call what is the
// Worker's decision (api-admin.ts).

import {
  err,
  isValidEmail,
  isValidSlug,
  mintTeamId,
  mintUserId,
  normalizeEmail,
  ok,
  parseAppearance,
  type Appearance,
  type CreateDeviceInput,
  type CreateInviteInput,
  type CreateUserInput,
  type DevicePeek,
  type IdentityRecord,
  type InviteRecord,
  type OrgSettings,
  type PrincipalRecord,
  type RedeemInviteInput,
  type RpcResult,
  type TeamMember,
  type TeamRecord,
  type TeamRole,
  type TokenScope,
  type UserPatch,
  type UserRecord,
  type UserRole,
  type UserStatus,
} from "@gunk/shared";

type Sql = SqlStorage;
type Value = string | number | null;

function run(sql: Sql, query: string, ...args: Value[]): number {
  const c = sql.exec(query, ...args);
  c.toArray();
  return c.rowsWritten;
}

function first<T extends Record<string, SqlStorageValue>>(sql: Sql, query: string, ...args: Value[]): T | null {
  return sql.exec<T>(query, ...args).toArray()[0] ?? null;
}

function all<T extends Record<string, SqlStorageValue>>(sql: Sql, query: string, ...args: Value[]): T[] {
  return sql.exec<T>(query, ...args).toArray();
}

const NAME_MAX = 100;
const ROLES: readonly UserRole[] = ["admin", "member"];
const STATUSES: readonly UserStatus[] = ["active", "disabled"];
const TEAM_ROLES: readonly TeamRole[] = ["owner", "member"];

function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const t = name.trim();
  return t.length > 0 && t.length <= NAME_MAX ? t : null;
}

/** A normalized email, null for null, or undefined when it isn't one. */
function cleanEmail(email: string | null): string | null | undefined {
  if (email === null) return null;
  if (typeof email !== "string") return undefined;
  const e = normalizeEmail(email);
  return isValidEmail(e) ? e : undefined;
}

// ---------------------------------------------------------------------------
// Users

type UserRow = {
  id: string;
  email: string | null;
  name: string;
  role: string;
  status: string;
  password_hash: string | null;
  session_version: number;
  /** 1 when an email-locked invite or GitHub vouched for `email`; reset when it changes. */
  email_verified: number;
  created_at: string;
  last_login_at: string | null;
  /** JSON (an Appearance with something in it), or NULL. */
  appearance: string | null;
};

function userRow(sql: Sql, uid: string): UserRow | null {
  return first<UserRow>(sql, "SELECT * FROM users WHERE id = ?", uid);
}

function toUser(sql: Sql, r: UserRow): UserRecord {
  const identities = all<{ provider: string; login: string | null }>(
    sql,
    "SELECT provider, login FROM identities WHERE user_id = ? ORDER BY provider, created_at",
    r.id,
  ).map((i) => ({ provider: i.provider, login: i.login }));
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role as UserRole,
    status: r.status as UserStatus,
    hasPassword: r.password_hash !== null,
    identities,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
    ...appearanceOf(r.appearance),
  };
}

/** `{ appearance }` from the stored JSON, or nothing when there's none (or it no longer parses). */
function appearanceOf(json: string | null): { appearance?: Appearance } {
  if (!json) return {};
  try {
    const a = parseAppearance(JSON.parse(json));
    return a && Object.keys(a).length > 0 ? { appearance: a } : {};
  } catch {
    return {};
  }
}

export function getUser(sql: Sql, uid: string): UserRecord | null {
  const r = userRow(sql, uid);
  return r ? toUser(sql, r) : null;
}

/** Team memberships of a user, in live (unarchived) teams. */
function teamsOf(sql: Sql, uid: string): Record<string, TeamRole> {
  const out: Record<string, TeamRole> = {};
  for (const r of all<{ team_id: string; role: string }>(
    sql,
    "SELECT m.team_id, m.role FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? AND t.archived_at IS NULL",
    uid,
  )) {
    out[r.team_id] = r.role as TeamRole;
  }
  return out;
}

export function principal(sql: Sql, uid: string): PrincipalRecord | null {
  const r = userRow(sql, uid);
  if (!r || r.status !== "active") return null;
  return { user: toUser(sql, r), teams: teamsOf(sql, uid), sessionVersion: r.session_version };
}

export function loginLookup(sql: Sql, email: string): { uid: string; passwordHash: string | null; status: UserStatus } | null {
  const e = typeof email === "string" ? normalizeEmail(email) : "";
  if (!e) return null;
  const r = first<UserRow>(sql, "SELECT * FROM users WHERE email = ?", e);
  return r ? { uid: r.id, passwordHash: r.password_hash, status: r.status as UserStatus } : null;
}

/**
 * The active-or-not user whose email is `email` and verified (an email-locked
 * invite or GitHub said so). GitHub sign-in auto-links only to these: an email
 * a user merely typed in proves nothing (PLAN-AUTH §2.3 step 4).
 */
export function verifiedEmailUser(sql: Sql, email: string): { uid: string; status: UserStatus } | null {
  const e = typeof email === "string" ? normalizeEmail(email) : "";
  if (!e) return null;
  const r = first<UserRow>(sql, "SELECT * FROM users WHERE email = ? AND email_verified = 1", e);
  return r ? { uid: r.id, status: r.status as UserStatus } : null;
}

/** Marks `uid`'s email verified when it is one of `emails` (verified by GitHub). */
export function markEmailVerified(sql: Sql, uid: string, emails: string[]): boolean {
  const list = JSON.stringify(emails.filter((e) => typeof e === "string").map(normalizeEmail));
  return run(sql, "UPDATE users SET email_verified = 1 WHERE id = ? AND email IN (SELECT value FROM json_each(?)) AND email_verified = 0", uid, list) > 0;
}

/** The stored hash, for checking the current password before a change. */
export function passwordHashOf(sql: Sql, uid: string): string | null {
  return userRow(sql, uid)?.password_hash ?? null;
}

export function setPassword(sql: Sql, uid: string, passwordHash: string | null): RpcResult<{ sessionVersion: number }> {
  const r = userRow(sql, uid);
  if (!r) return err("not_found", "no such user");
  run(sql, "UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?", passwordHash, uid);
  return ok({ sessionVersion: r.session_version + 1 });
}

function emailTaken(sql: Sql, email: string, except: string | null): boolean {
  return first(sql, "SELECT 1 AS x FROM users WHERE email = ? AND id IS NOT ?", email, except) !== null;
}

/** `emailVerified`: the email came from an email-locked invite or GitHub's verified list. */
export function createUser(sql: Sql, input: CreateUserInput, now: string, emailVerified = false): RpcResult<UserRecord> {
  const name = cleanName(input.name);
  if (!name) return err("bad_request", `name must be 1-${NAME_MAX} characters`);
  const email = cleanEmail(input.email);
  if (email === undefined) return err("bad_request", "not a valid email address");
  if (!ROLES.includes(input.role)) return err("bad_request", "role must be admin or member");
  if (email && emailTaken(sql, email, null)) return err("conflict", "a user with that email exists");
  const id = mintUserId(Date.parse(now) || Date.now());
  run(
    sql,
    `INSERT INTO users(id, email, name, role, status, password_hash, session_version, email_verified, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 'active', ?, 0, ?, ?, NULL)`,
    id,
    email,
    name,
    input.role,
    input.passwordHash ?? null,
    emailVerified && email ? 1 : 0,
    now,
  );
  return ok(getUser(sql, id)!);
}

function activeAdmins(sql: Sql): number {
  return first<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'")!.n;
}

export function updateUser(sql: Sql, uid: string, patch: UserPatch): RpcResult<UserRecord> {
  const r = userRow(sql, uid);
  if (!r) return err("not_found", "no such user");
  const sets: string[] = [];
  const args: Value[] = [];
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (!name) return err("bad_request", `name must be 1-${NAME_MAX} characters`);
    sets.push("name = ?");
    args.push(name);
  }
  if (patch.email !== undefined) {
    const email = cleanEmail(patch.email);
    if (email === undefined) return err("bad_request", "not a valid email address");
    if (email && emailTaken(sql, email, uid)) return err("conflict", "a user with that email exists");
    if (email !== r.email) {
      // A new address is unverified until something vouches for it again.
      sets.push("email = ?", "email_verified = 0");
      args.push(email);
    }
  }
  if (patch.role !== undefined && !ROLES.includes(patch.role)) return err("bad_request", "role must be admin or member");
  if (patch.status !== undefined && !STATUSES.includes(patch.status)) return err("bad_request", "status must be active or disabled");
  const role = patch.role ?? r.role;
  const status = patch.status ?? r.status;
  const wasActiveAdmin = r.role === "admin" && r.status === "active";
  if (wasActiveAdmin && (role !== "admin" || status !== "active") && activeAdmins(sql) <= 1) {
    return err("conflict", "this is the last active admin: make someone else an admin first");
  }
  const changedAccess = role !== r.role || status !== r.status;
  if (changedAccess) {
    sets.push("role = ?", "status = ?");
    args.push(role, status);
  }
  if (changedAccess || patch.revokeSessions) sets.push("session_version = session_version + 1");
  if (patch.appearance !== undefined) {
    const a = patch.appearance === null ? {} : parseAppearance(patch.appearance);
    if (!a) return err("bad_request", "appearance must be { accent?, theme? } with a known accent and theme");
    sets.push("appearance = ?");
    args.push(Object.keys(a).length > 0 ? JSON.stringify(a) : null);
  }
  if (patch.lastLoginAt !== undefined) {
    sets.push("last_login_at = ?");
    args.push(patch.lastLoginAt);
  }
  if (sets.length > 0) run(sql, `UPDATE users SET ${sets.join(", ")} WHERE id = ?`, ...args, uid);
  return ok(getUser(sql, uid)!);
}

export function listUsers(sql: Sql): UserRecord[] {
  return all<UserRow>(sql, "SELECT * FROM users ORDER BY created_at, rowid").map((r) => toUser(sql, r));
}

// ---------------------------------------------------------------------------
// Identities

type IdentityRow = { provider: string; subject: string; user_id: string; login: string | null; email: string | null; created_at: string };

const toIdentity = (r: IdentityRow): IdentityRecord => ({
  provider: r.provider,
  subject: r.subject,
  userId: r.user_id,
  login: r.login,
  email: r.email,
  createdAt: r.created_at,
});

export function findIdentity(sql: Sql, provider: string, subject: string): IdentityRecord | null {
  const r = first<IdentityRow>(sql, "SELECT * FROM identities WHERE provider = ? AND subject = ?", provider, subject);
  return r ? toIdentity(r) : null;
}

export function linkIdentity(sql: Sql, input: Omit<IdentityRecord, "createdAt">, now: string): RpcResult<IdentityRecord> {
  if (!input.provider || !input.subject) return err("bad_request", "provider and subject are required");
  if (!userRow(sql, input.userId)) return err("not_found", "no such user");
  const existing = findIdentity(sql, input.provider, input.subject);
  if (existing && existing.userId !== input.userId) return err("conflict", `that ${input.provider} account is linked to another user`);
  const other = first<IdentityRow>(sql, "SELECT * FROM identities WHERE user_id = ? AND provider = ? AND subject <> ?", input.userId, input.provider, input.subject);
  if (other) return err("conflict", `this user already has a ${input.provider} account linked`);
  run(
    sql,
    `INSERT INTO identities(provider, subject, user_id, login, email, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (provider, subject) DO UPDATE SET login = excluded.login, email = excluded.email`,
    input.provider,
    input.subject,
    input.userId,
    input.login,
    input.email,
    existing?.createdAt ?? now,
  );
  return ok(findIdentity(sql, input.provider, input.subject)!);
}

export function unlinkIdentity(sql: Sql, uid: string, provider: string): RpcResult<{ unlinked: true }> {
  const r = userRow(sql, uid);
  if (!r) return err("not_found", "no such user");
  const mine = all<IdentityRow>(sql, "SELECT * FROM identities WHERE user_id = ?", uid);
  if (!mine.some((i) => i.provider === provider)) return err("not_found", `no ${provider} account is linked`);
  const others = mine.filter((i) => i.provider !== provider).length;
  if (r.password_hash === null && others === 0) return err("conflict", "it's the only way to sign in: set a password first");
  run(sql, "DELETE FROM identities WHERE user_id = ? AND provider = ?", uid, provider);
  return ok({ unlinked: true });
}

// ---------------------------------------------------------------------------
// Teams

type TeamRow = { id: string; slug: string; name: string; created_at: string; archived_at: string | null };

const toTeam = (r: TeamRow): TeamRecord => ({ id: r.id, slug: r.slug, name: r.name, createdAt: r.created_at, archivedAt: r.archived_at });

export function teamById(sql: Sql, id: string): TeamRow | null {
  return first<TeamRow>(sql, "SELECT * FROM teams WHERE id = ?", id);
}

/** By ID or slug (what a URL or a request body names). Slugs have no "_", so they never look like an ID. */
export function teamByRef(sql: Sql, idOrSlug: string): TeamRow | null {
  return first<TeamRow>(sql, "SELECT * FROM teams WHERE id = ? OR slug = ?", idOrSlug, idOrSlug);
}

export function createTeam(sql: Sql, input: { slug: string; name: string; ownerId: string }, now: string): RpcResult<TeamRecord> {
  if (typeof input.slug !== "string" || !isValidSlug(input.slug)) return err("bad_request", "slug must be 1-64 chars of [a-z0-9-]");
  const name = cleanName(input.name);
  if (!name) return err("bad_request", `name must be 1-${NAME_MAX} characters`);
  if (!userRow(sql, input.ownerId)) return err("not_found", "no such user");
  if (first(sql, "SELECT 1 AS x FROM teams WHERE slug = ?", input.slug)) return err("conflict", `team "${input.slug}" exists`);
  const id = mintTeamId(Date.parse(now) || Date.now());
  run(sql, "INSERT INTO teams(id, slug, name, created_at, archived_at) VALUES (?, ?, ?, ?, NULL)", id, input.slug, name, now);
  run(sql, "INSERT INTO team_members(team_id, user_id, role, added_at) VALUES (?, ?, 'owner', ?)", id, input.ownerId, now);
  return ok(toTeam(teamById(sql, id)!));
}

export function updateTeam(
  sql: Sql,
  teamId: string,
  patch: { name?: string; slug?: string; archived?: boolean },
  now: string,
): RpcResult<TeamRecord> {
  const t = teamById(sql, teamId);
  if (!t) return err("not_found", "no such team");
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (!name) return err("bad_request", `name must be 1-${NAME_MAX} characters`);
    run(sql, "UPDATE teams SET name = ? WHERE id = ?", name, t.id);
  }
  if (patch.slug !== undefined && patch.slug !== t.slug) {
    if (typeof patch.slug !== "string" || !isValidSlug(patch.slug)) return err("bad_request", "slug must be 1-64 chars of [a-z0-9-]");
    if (first(sql, "SELECT 1 AS x FROM teams WHERE slug = ?", patch.slug)) return err("conflict", `team "${patch.slug}" exists`);
    run(sql, "UPDATE teams SET slug = ? WHERE id = ?", patch.slug, t.id);
  }
  if (patch.archived !== undefined) {
    run(sql, "UPDATE teams SET archived_at = ? WHERE id = ?", patch.archived ? (t.archived_at ?? now) : null, t.id);
  }
  return ok(toTeam(teamById(sql, t.id)!));
}

export function listTeams(sql: Sql, opts: { archived?: boolean }): TeamRecord[] {
  const where = opts.archived ? "" : "WHERE archived_at IS NULL";
  return all<TeamRow>(sql, `SELECT * FROM teams ${where} ORDER BY lower(name), slug`).map(toTeam);
}

type MemberRow = { team_id: string; user_id: string; role: string; added_at: string; name: string; email: string | null };

const toMember = (r: MemberRow): TeamMember => ({
  teamId: r.team_id,
  userId: r.user_id,
  role: r.role as TeamRole,
  addedAt: r.added_at,
  name: r.name,
  email: r.email,
});

function members(sql: Sql, teamId: string): TeamMember[] {
  return all<MemberRow>(
    sql,
    `SELECT m.team_id, m.user_id, m.role, m.added_at, u.name, u.email FROM team_members m JOIN users u ON u.id = m.user_id
     WHERE m.team_id = ? ORDER BY m.role DESC, lower(u.name)`,
    teamId,
  ).map(toMember);
}

export function getTeam(sql: Sql, idOrSlug: string): RpcResult<{ team: TeamRecord; members: TeamMember[] }> {
  const t = teamByRef(sql, idOrSlug);
  if (!t) return err("not_found", "no such team");
  return ok({ team: toTeam(t), members: members(sql, t.id) });
}

function owners(sql: Sql, teamId: string): number {
  return first<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'owner'", teamId)!.n;
}

export function setMember(sql: Sql, teamId: string, uid: string, role: TeamRole, now: string): RpcResult<TeamMember> {
  if (!TEAM_ROLES.includes(role)) return err("bad_request", "role must be owner or member");
  const t = teamById(sql, teamId);
  if (!t) return err("not_found", "no such team");
  if (t.archived_at) return err("conflict", "the team is archived");
  if (!userRow(sql, uid)) return err("not_found", "no such user");
  const cur = first<{ role: string }>(sql, "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?", teamId, uid);
  if (cur?.role === "owner" && role !== "owner" && owners(sql, teamId) <= 1) {
    return err("conflict", "a team needs an owner: make someone else an owner first");
  }
  run(
    sql,
    `INSERT INTO team_members(team_id, user_id, role, added_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (team_id, user_id) DO UPDATE SET role = excluded.role`,
    teamId,
    uid,
    role,
    now,
  );
  return ok(members(sql, teamId).find((m) => m.userId === uid)!);
}

export function removeMember(sql: Sql, teamId: string, uid: string): RpcResult<{ removed: true }> {
  const cur = first<{ role: string }>(sql, "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?", teamId, uid);
  if (!cur) return err("not_found", "not a member of that team");
  if (cur.role === "owner" && owners(sql, teamId) <= 1) return err("conflict", "a team needs an owner: make someone else an owner first");
  run(sql, "DELETE FROM team_members WHERE team_id = ? AND user_id = ?", teamId, uid);
  return ok({ removed: true });
}

// ---------------------------------------------------------------------------
// Invites

type InviteRow = {
  id: string;
  secret_hash: string;
  kind: string;
  email: string | null;
  user_id: string | null;
  role: string;
  team_id: string | null;
  team_role: string | null;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  revoked_at: string | null;
};

const toInvite = (r: InviteRow): InviteRecord => ({
  id: r.id,
  kind: r.kind as InviteRecord["kind"],
  email: r.email,
  userId: r.user_id,
  role: r.role as UserRole,
  teamId: r.team_id,
  teamRole: r.team_role as TeamRole | null,
  createdBy: r.created_by,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  usedAt: r.used_at,
  usedBy: r.used_by,
});

export function getInvite(sql: Sql, id: string): InviteRecord | null {
  const r = first<InviteRow>(sql, "SELECT * FROM invites WHERE id = ?", id);
  return r ? toInvite(r) : null;
}

export function createInvite(sql: Sql, input: CreateInviteInput, now: string): RpcResult<InviteRecord> {
  if (input.kind !== "join" && input.kind !== "reset") return err("bad_request", "kind must be join or reset");
  if (!ROLES.includes(input.role)) return err("bad_request", "role must be admin or member");
  const email = cleanEmail(input.email);
  if (email === undefined) return err("bad_request", "not a valid email address");
  if (input.kind === "reset" && (!input.userId || !userRow(sql, input.userId))) return err("not_found", "no such user");
  if (input.kind === "join" && email && emailTaken(sql, email, null)) return err("conflict", "a user with that email exists");
  if (input.teamId !== null) {
    const t = teamById(sql, input.teamId);
    if (!t || t.archived_at) return err("not_found", "no such team");
    if (input.teamRole !== null && !TEAM_ROLES.includes(input.teamRole)) return err("bad_request", "teamRole must be owner or member");
  }
  if (!(Date.parse(input.expiresAt) > Date.parse(now))) return err("bad_request", "expiresAt must be in the future");
  run(
    sql,
    `INSERT INTO invites(id, secret_hash, kind, email, user_id, role, team_id, team_role, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id,
    input.secretHash,
    input.kind,
    input.kind === "join" ? email : null,
    input.kind === "reset" ? input.userId : null,
    input.kind === "join" ? input.role : "member",
    input.kind === "join" ? input.teamId : null,
    input.kind === "join" && input.teamId ? (input.teamRole ?? "member") : null,
    input.createdBy,
    now,
    input.expiresAt,
  );
  return ok(getInvite(sql, input.id)!);
}

function liveInvite(sql: Sql, id: string, secretHash: string, now: string): RpcResult<InviteRow> {
  const r = first<InviteRow>(sql, "SELECT * FROM invites WHERE id = ?", id);
  // Same answer for an unknown ID and a wrong secret. The hashes are of 32 random bytes: plain equality is fine.
  if (!r || r.secret_hash !== secretHash) return err("not_found", "no such invite");
  if (r.used_at || r.revoked_at) return err("gone", "this invite was already used or revoked");
  if (Date.parse(r.expires_at) <= Date.parse(now)) return err("gone", "this invite has expired");
  return ok(r);
}

export function peekInvite(sql: Sql, id: string, secretHash: string, now: string): RpcResult<{ invite: InviteRecord; teamName: string | null }> {
  const r = liveInvite(sql, id, secretHash, now);
  if (!r.ok) return r;
  const team = r.value.team_id ? teamById(sql, r.value.team_id) : null;
  return ok({ invite: toInvite(r.value), teamName: team?.name ?? null });
}

export function redeemInvite(sql: Sql, input: RedeemInviteInput): RpcResult<{ user: UserRecord; sessionVersion: number }> {
  const live = liveInvite(sql, input.id, input.secretHash, input.now);
  if (!live.ok) return live;
  const inv = live.value;

  if (inv.kind === "reset") {
    if (!input.passwordHash) return err("bad_request", "a password is required");
    const set = setPassword(sql, inv.user_id!, input.passwordHash);
    if (!set.ok) return set;
    run(sql, "UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?", input.now, inv.user_id, inv.id);
    return ok({ user: getUser(sql, inv.user_id!)!, sessionVersion: set.value.sessionVersion });
  }

  if (!input.user) return err("bad_request", "the new user's details are required");
  let email = input.user.email === null ? inv.email : cleanEmail(input.user.email);
  if (email === undefined) return err("bad_request", "not a valid email address");
  if (inv.email && email !== inv.email) return err("conflict", "this invite is for another email address");
  if (input.identity) {
    const linked = findIdentity(sql, input.identity.provider, input.identity.subject);
    if (linked) return err("conflict", `that ${input.identity.provider} account is linked to another user`);
  }
  email ??= null;
  // Verified when the invite locked the email, or it is the identity's (GitHub-verified) email.
  const verified = email !== null && (inv.email !== null || (input.identity?.email != null && normalizeEmail(input.identity.email) === email));
  const created = createUser(sql, { ...input.user, email, role: inv.role as UserRole }, input.now, verified);
  if (!created.ok) return created;
  const uid = created.value.id;
  if (inv.team_id) {
    const t = teamById(sql, inv.team_id);
    if (t && !t.archived_at) {
      run(sql, "INSERT OR IGNORE INTO team_members(team_id, user_id, role, added_at) VALUES (?, ?, ?, ?)", t.id, uid, inv.team_role ?? "member", input.now);
    }
  }
  if (input.identity) {
    const l = linkIdentity(sql, { ...input.identity, userId: uid }, input.now);
    if (!l.ok) return l;
  }
  run(sql, "UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?", input.now, uid, inv.id);
  return ok({ user: getUser(sql, uid)!, sessionVersion: 0 });
}

export function listInvites(sql: Sql, filter: { teamId?: string }, now: string): InviteRecord[] {
  const rows = filter.teamId
    ? all<InviteRow>(sql, "SELECT * FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND team_id = ? ORDER BY created_at DESC", now, filter.teamId)
    : all<InviteRow>(sql, "SELECT * FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC", now);
  return rows.map(toInvite);
}

export function revokeInvite(sql: Sql, id: string, now: string): RpcResult<{ revoked: true }> {
  const r = first<InviteRow>(sql, "SELECT * FROM invites WHERE id = ?", id);
  if (!r) return err("not_found", "no such invite");
  if (r.used_at) return err("gone", "this invite was already used");
  if (!r.revoked_at) run(sql, "UPDATE invites SET revoked_at = ? WHERE id = ?", now, id);
  return ok({ revoked: true });
}

// ---------------------------------------------------------------------------
// CLI device codes (PLAN-AUTH §2.6)

type DeviceRow = {
  device_hash: string;
  user_code: string;
  client_name: string;
  scope: string;
  ip: string | null;
  status: string;
  user_id: string | null;
  token_id: string | null;
  token_plain: string | null;
  last_poll_at: number | null;
  created_at: string;
  expires_at: string;
};

/** The CLI polls every 5 s; a poll sooner than this after the last one is told to slow down. */
export const DEVICE_POLL_MIN_MS = 4_000;

const toPeek = (r: DeviceRow): DevicePeek => ({
  userCode: r.user_code,
  clientName: r.client_name,
  scope: r.scope as TokenScope,
  ip: r.ip,
  status: r.status as DevicePeek["status"],
  expiresAt: r.expires_at,
});

export function createDevice(sql: Sql, input: CreateDeviceInput, now: string): RpcResult<{ expiresAt: string }> {
  const name = cleanName(input.clientName);
  if (!name) return err("bad_request", `clientName must be 1-${NAME_MAX} characters`);
  if (input.scope !== "admin" && input.scope !== "rw" && input.scope !== "ro") return err("bad_request", "scope must be admin, rw or ro");
  // Expired codes are of no use to anyone: drop them while we're here.
  run(sql, "DELETE FROM device_codes WHERE expires_at <= ?", now);
  if (first(sql, "SELECT 1 AS x FROM device_codes WHERE user_code = ? OR device_hash = ?", input.userCode, input.deviceHash)) {
    return err("conflict", "code in use");
  }
  run(
    sql,
    `INSERT INTO device_codes(device_hash, user_code, client_name, scope, ip, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    input.deviceHash,
    input.userCode,
    name,
    input.scope,
    input.ip,
    now,
    input.expiresAt,
  );
  return ok({ expiresAt: input.expiresAt });
}

function deviceByUserCode(sql: Sql, userCode: string): DeviceRow | null {
  return first<DeviceRow>(sql, "SELECT * FROM device_codes WHERE user_code = ?", userCode);
}

export function peekDevice(sql: Sql, userCode: string, now: string): RpcResult<DevicePeek> {
  const r = deviceByUserCode(sql, userCode);
  if (!r) return err("not_found", "no such code");
  if (Date.parse(r.expires_at) <= Date.parse(now)) return err("gone", "this code has expired");
  return ok(toPeek(r));
}

/**
 * The decision on a pending code. On approval, `mint` (the caller's token
 * insert) runs in the same turn and its plaintext is held for the first poll.
 */
export function decideDevice(
  sql: Sql,
  userCode: string,
  now: string,
  decision: { approve: false } | { approve: true; uid: string; mint: (scope: TokenScope, name: string) => RpcResult<{ token: string; id: string }>; admin: boolean },
): RpcResult<DevicePeek> {
  const r = deviceByUserCode(sql, userCode);
  if (!r) return err("not_found", "no such code");
  if (Date.parse(r.expires_at) <= Date.parse(now)) return err("gone", "this code has expired");
  if (r.status !== "pending") return err("conflict", `this code was already ${r.status === "denied" ? "denied" : "approved"}`);
  if (!decision.approve) {
    run(sql, "UPDATE device_codes SET status = 'denied' WHERE device_hash = ?", r.device_hash);
    return ok({ ...toPeek(r), status: "denied" });
  }
  const scope: TokenScope = r.scope === "admin" && !decision.admin ? "rw" : (r.scope as TokenScope);
  const minted = decision.mint(scope, r.client_name);
  if (!minted.ok) return minted;
  run(
    sql,
    "UPDATE device_codes SET status = 'approved', user_id = ?, token_id = ?, token_plain = ? WHERE device_hash = ?",
    decision.uid,
    minted.value.id,
    minted.value.token,
    r.device_hash,
  );
  return ok({ ...toPeek(r), status: "approved", scope });
}

export type DevicePollRow = { status: "pending" | "slow_down" | "denied" | "expired" } | { status: "done"; token: string; uid: string };

export function pollDevice(sql: Sql, deviceHash: string, nowMs: number): RpcResult<DevicePollRow> {
  const r = first<DeviceRow>(sql, "SELECT * FROM device_codes WHERE device_hash = ?", deviceHash);
  if (!r) return err("not_found", "no such device code");
  if (r.status === "denied") return ok({ status: "denied" });
  if (r.status === "approved" && r.token_plain && r.user_id) {
    run(sql, "UPDATE device_codes SET status = 'done', token_plain = NULL WHERE device_hash = ?", deviceHash);
    return ok({ status: "done", token: r.token_plain, uid: r.user_id });
  }
  if (r.status === "done" || Date.parse(r.expires_at) <= nowMs) return ok({ status: "expired" });
  const last = r.last_poll_at;
  run(sql, "UPDATE device_codes SET last_poll_at = ? WHERE device_hash = ?", nowMs, deviceHash);
  if (last !== null && nowMs - last < DEVICE_POLL_MIN_MS) return ok({ status: "slow_down" });
  return ok({ status: "pending" });
}

// ---------------------------------------------------------------------------
// Settings

function parseList(v: string | undefined): string[] {
  try {
    const a: unknown = JSON.parse(v ?? "[]");
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function getSettings(sql: Sql): OrgSettings {
  const kv = new Map(all<{ key: string; value: string }>(sql, "SELECT key, value FROM settings").map((r) => [r.key, r.value]));
  return {
    orgName: kv.get("org_name") ?? "",
    signup: kv.get("signup") === "allowlist" ? "allowlist" : "invite",
    allowedGithubOrgs: parseList(kv.get("allowed_github_orgs")),
    allowedEmailDomains: parseList(kv.get("allowed_email_domains")),
    defaultOrgAccess: kv.get("default_org_access") === "read" ? "read" : "none",
    membersCreateTeams: kv.get("members_create_teams") === "true",
  };
}

const GITHUB_ORG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function cleanList(v: unknown, re: RegExp, lower: boolean, what: string): RpcResult<string[]> {
  if (!Array.isArray(v) || v.length > 100) return err("bad_request", `${what} must be a list of at most 100`);
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") return err("bad_request", `${what} must be strings`);
    const s = lower ? x.trim().toLowerCase() : x.trim();
    if (!re.test(s)) return err("bad_request", `${JSON.stringify(x)} is not a valid ${what.replace(/s$/, "")}`);
    if (!out.includes(s)) out.push(s);
  }
  return ok(out);
}

export function patchSettings(sql: Sql, patch: Partial<OrgSettings>): RpcResult<OrgSettings> {
  const writes: [string, string][] = [];
  if (patch.orgName !== undefined) {
    if (typeof patch.orgName !== "string" || patch.orgName.trim().length > NAME_MAX) return err("bad_request", `orgName must be at most ${NAME_MAX} characters`);
    writes.push(["org_name", patch.orgName.trim()]);
  }
  if (patch.signup !== undefined) {
    if (patch.signup !== "invite" && patch.signup !== "allowlist") return err("bad_request", 'signup must be "invite" or "allowlist"');
    writes.push(["signup", patch.signup]);
  }
  if (patch.allowedGithubOrgs !== undefined) {
    const l = cleanList(patch.allowedGithubOrgs, GITHUB_ORG_RE, false, "GitHub orgs");
    if (!l.ok) return l;
    writes.push(["allowed_github_orgs", JSON.stringify(l.value)]);
  }
  if (patch.allowedEmailDomains !== undefined) {
    const l = cleanList(patch.allowedEmailDomains, DOMAIN_RE, true, "email domains");
    if (!l.ok) return l;
    writes.push(["allowed_email_domains", JSON.stringify(l.value)]);
  }
  if (patch.defaultOrgAccess !== undefined) {
    if (patch.defaultOrgAccess !== "none" && patch.defaultOrgAccess !== "read") return err("bad_request", 'defaultOrgAccess must be "none" or "read"');
    writes.push(["default_org_access", patch.defaultOrgAccess]);
  }
  if (patch.membersCreateTeams !== undefined) {
    if (typeof patch.membersCreateTeams !== "boolean") return err("bad_request", "membersCreateTeams must be a boolean");
    writes.push(["members_create_teams", String(patch.membersCreateTeams)]);
  }
  for (const [k, v] of writes) run(sql, "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", k, v);
  return ok(getSettings(sql));
}
