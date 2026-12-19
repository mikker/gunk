// Who an /api or /mcp request acts as (PLAN-AUTH §2.1, A4). The Worker reads
// the credential (bearer token, BOOTSTRAP_TOKEN, session cookie), resolves the
// user and their teams from IndexDO, and caches that per isolate for
// LIMITS.principalCacheMs. /c/ and /s/ never come here.

import {
  type Attribution,
  GunkError,
  type Grant,
  type IndexDORpc,
  LEGACY_OWNER_ID,
  LEGACY_OWNER_NAME,
  LIMITS,
  parseBearer,
  type Principal,
  type PrincipalRecord,
  type TokenScope,
  userActor,
  type Viewer,
} from "@gunk/shared";
import { attribution, BOOTSTRAP_ACTOR, type BearerMatch, readSession, sameOriginProblem } from "./auth";
import { type Ctx, indexStub } from "./context";

// ---------------------------------------------------------------------------
// The cache

export type PrincipalCache = {
  /** The user's record, from cache when fresh (hits only), else from IndexDO. null = unknown or disabled. */
  get(uid: string, index: () => Pick<IndexDORpc, "principal">, opts?: { fresh?: boolean }): Promise<PrincipalRecord | null>;
  /** Drops a user (after a change made here); other isolates catch up within principalCacheMs. */
  forget(uid: string): void;
};

export function createPrincipalCache(now: () => number = Date.now): PrincipalCache {
  const cache = new Map<string, { record: PrincipalRecord; at: number }>();
  return {
    async get(uid, index, opts = {}) {
      const t = now();
      const hit = cache.get(uid);
      if (hit && !opts.fresh && t - hit.at < LIMITS.principalCacheMs) return hit.record;
      const record = await index().principal(uid);
      if (cache.size > 1000) cache.clear();
      if (record) cache.set(uid, { record, at: t });
      else cache.delete(uid);
      return record;
    },
    forget(uid) {
      cache.delete(uid);
    },
  };
}

/** Whether a team is live (exists, not archived), cached per isolate like principals. */
export type TeamCache = {
  live(teamId: string, index: () => { teamLive(teamId: string): Promise<boolean> }): Promise<boolean>;
  /** Drops a team (after archiving or restoring it here); other isolates catch up within principalCacheMs. */
  forget(teamId: string): void;
};

export function createTeamCache(now: () => number = Date.now): TeamCache {
  const cache = new Map<string, { live: boolean; at: number }>();
  return {
    async live(teamId, index) {
      const t = now();
      const hit = cache.get(teamId);
      if (hit && t - hit.at < LIMITS.principalCacheMs) return hit.live;
      const live = await index().teamLive(teamId);
      if (cache.size > 1000) cache.clear();
      cache.set(teamId, { live, at: t });
      return live;
    },
    forget(teamId) {
      cache.delete(teamId);
    },
  };
}

// ---------------------------------------------------------------------------
// Authentication

/** An authenticated request: the principal, and what its writes record. */
export type Authed = { p: Principal; by: Attribution };

/**
 * Bearer token first; else the session cookie, with the same-origin checks.
 * Throws unauthorized (401) or forbidden (cross-site cookie use).
 */
export async function authenticate(c: Ctx): Promise<Authed> {
  const bearer = parseBearer(c.request.headers.get("Authorization"));
  if (bearer) {
    const m = await c.state.tokens.verify(bearer, {
      bootstrapToken: c.env.BOOTSTRAP_TOKEN,
      index: () => indexStub(c.env),
      waitUntil: (pr) => c.exec.waitUntil(pr),
    });
    const a = m ? await fromBearer(c, m) : null;
    if (!a) throw new GunkError("unauthorized", "invalid token");
    return a;
  }
  const s = await readSession(c.request, await c.key());
  if (s) {
    const problem = sameOriginProblem(c.request, c.origin);
    if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
    const record = await sessionRecord(c, s.u, s.v);
    if (record) {
      const p = principalFrom(record, "admin", "session");
      return { p, by: named(attribution(userActor(record.user.id), c.request, "web"), p.name) };
    }
  }
  throw new GunkError("unauthorized", "authentication required");
}

/**
 * The user behind a session, if the cookie's version is current. A cookie
 * newer than the cached record is re-checked once against IndexDO (signed
 * after a password change elsewhere); an older one is just refused, so a
 * revoked cookie doesn't send every request to IndexDO.
 */
async function sessionRecord(c: Ctx, uid: string, version: number): Promise<PrincipalRecord | null> {
  const index = () => indexStub(c.env);
  let record = await c.state.principals.get(uid, index);
  if (record && version > record.sessionVersion) record = await c.state.principals.get(uid, index, { fresh: true });
  return record && record.sessionVersion === version ? record : null;
}

async function fromBearer(c: Ctx, m: BearerMatch): Promise<Authed | null> {
  const index = () => indexStub(c.env);
  if (m.via === "bootstrap") {
    // Break glass (A7): an admin as usr_owner even if that user was demoted or disabled.
    const owner = await c.state.principals.get(LEGACY_OWNER_ID, index);
    const p: Principal = {
      uid: LEGACY_OWNER_ID,
      name: owner?.user.name ?? LEGACY_OWNER_NAME,
      admin: true,
      teams: owner?.teams ?? {},
      scope: "admin",
      via: "bootstrap",
    };
    return { p, by: attribution(BOOTSTRAP_ACTOR, c.request) };
  }
  const r = m.record;
  if (r.teamId !== null) {
    // A team service token acts in its team only, never as a person (A11), and
    // only while the team is live: archiving it stops its tokens (within principalCacheMs).
    if (!(await c.state.teams.live(r.teamId, index))) return null;
    const scope: TokenScope = r.scope === "admin" ? "rw" : r.scope;
    const p: Principal = { uid: null, name: r.name, admin: false, teams: { [r.teamId]: "member" }, scope, via: "token", tokenId: r.id };
    return { p, by: attribution(r.actor, c.request) };
  }
  const record = r.userId ? await c.state.principals.get(r.userId, index) : null;
  if (!record) return null; // unknown or disabled user: every token of theirs stops (within principalCacheMs)
  const p = principalFrom(record, r.scope, "token", r.id);
  // Tokens from before PLAN-AUTH keep their actor (token:<name>); a name only goes with a person's actor.
  const by = attribution(r.actor, c.request);
  return { p, by: r.actor === userActor(record.user.id) ? named(by, p.name) : by };
}

/**
 * A person's principal. Admin scope works only while the user is an admin
 * (§2.1): asked for by anyone else, it is rw. A session asks for "admin".
 */
export function principalFrom(record: PrincipalRecord, scope: TokenScope, via: Principal["via"], tokenId?: string): Principal {
  const admin = record.user.role === "admin";
  return {
    uid: record.user.id,
    name: record.user.name,
    admin,
    teams: record.teams,
    scope: scope === "admin" && !admin ? "rw" : scope,
    via,
    ...(tokenId ? { tokenId } : {}),
  };
}

function named(by: Attribution, name: string): Attribution {
  return { ...by, name };
}

/**
 * The user of the request's session cookie, without the same-origin checks:
 * only for top-level navigations that carry their own CSRF proof (the OAuth
 * callback's signed state). null when there is no valid, current session.
 */
export async function sessionUserId(c: Ctx): Promise<string | null> {
  const s = await readSession(c.request, await c.key());
  if (!s) return null;
  return (await sessionRecord(c, s.u, s.v))?.user.id ?? null;
}

/**
 * The session cookie's user as a principal, without the same-origin checks: only
 * for the app relaunch (`GET /_/open/<id>`, open.ts), a top-level navigation
 * that hands the signed-in user a capability in their own address bar and
 * nothing to the page that sent them there. null without a valid, current session.
 */
export async function sessionAuthed(c: Ctx): Promise<Authed | null> {
  const s = await readSession(c.request, await c.key());
  if (!s) return null;
  const record = await sessionRecord(c, s.u, s.v);
  if (!record) return null;
  const p = principalFrom(record, "admin", "session");
  return { p, by: named(attribution(userActor(record.user.id), c.request, "web"), p.name) };
}

/** authenticate(), or null instead of a 401. Cross-site cookie use still throws. */
export async function maybeAuthenticate(c: Ctx): Promise<Authed | null> {
  try {
    return await authenticate(c);
  } catch (e) {
    if (e instanceof GunkError && e.code === "unauthorized") return null;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// What the rest of the Worker hands on

/**
 * Whether the principal may use admin powers now: an admin with admin scope.
 * An admin's rw or ro token acts as a plain member (no override of item access).
 */
export function actsAsAdmin(p: Principal): boolean {
  return p.admin && p.scope === "admin";
}

/** The Grant an ItemDO call carries for this principal. */
export function grantOf(p: Principal): Grant {
  return { kind: "user", uid: p.uid, admin: actsAsAdmin(p), teams: p.teams, scope: p.scope };
}

/** The Viewer IndexDO.list filters by: from the principal, never from the client. */
export function viewerOf(p: Principal): Viewer {
  return { uid: p.uid, admin: actsAsAdmin(p), teams: p.teams };
}

/** Throws forbidden unless the principal is an admin (with admin scope). */
export function requireAdmin(p: Principal): void {
  if (!actsAsAdmin(p)) throw new GunkError("forbidden", "only an admin can do this");
}

/** Throws forbidden unless the principal is a person (not a team service token). */
export function requireUser(p: Principal): string {
  if (p.uid === null) throw new GunkError("forbidden", "a team token can't do this");
  return p.uid;
}
