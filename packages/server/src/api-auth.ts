// Signing in and out (PLAN-AUTH §2): /api/session, /api/auth/* and /api/me*.
//
//   GET    /api/auth/providers         { github, password: true, legacyPassword, orgName }
//   POST   /api/auth/login             { email?, password } -> SessionInfo + Set-Cookie
//   POST   /api/session                the same (alias for CLIs from before PLAN-AUTH)
//   GET    /api/session                SessionInfo, or { authenticated: false }
//   DELETE /api/session[?all=1]        { authenticated: false } + cleared cookie; all=1 logs out everywhere
//   POST   /api/auth/invite            { invite } -> { kind, email, role, teamName, expiresAt }
//   POST   /api/auth/register          { invite, name?, email?, password } -> SessionInfo + Set-Cookie
//   POST   /api/auth/device            { clientName, scope? } -> { deviceCode, userCode, verificationUrl, interval, expiresIn }
//   POST   /api/auth/device/token      { deviceCode } -> { token, user } once; else 400 with details.reason
//                                      "authorization_pending" | "slow_down" | "denied" | "expired"
//   POST   /api/auth/device/approve    { userCode, approve? } -> { device }; without `approve`, just the device (for the page).
//                                      Cookie sessions only: a token can't mint more tokens.
//   PATCH  /api/me                     { name?, email?, currentPassword?, password?: { current?, next } } -> { user }
//                                      email and password: cookie sessions only; a new email needs
//                                      currentPassword when the user has a password
//   DELETE /api/me/identities/:provider -> { unlinked: true }
//   GET    /api/auth/github[/callback] oauth.ts
//
// SessionInfo: { authenticated: true, actor, user: UserRecord | null, teams: [{ id, slug, name, role }],
//               admin, scope, via }. `user` is null for a team service token.

import {
  DUMMY_PASSWORD_HASH,
  errorResponse,
  GunkError,
  hashDeviceCode,
  hashInviteSecret,
  hashPassword,
  type IndexDORpc,
  LEGACY_OWNER_ID,
  LIMITS,
  mintDeviceCode,
  mintUserCode,
  normalizeEmail,
  normalizeUserCode,
  parseInviteCode,
  passwordProblem,
  type Principal,
  type PrincipalRecord,
  sessionClearCookie,
  sessionSetCookie,
  signSession,
  type TeamRole,
  type TokenScope,
  type UserRecord,
  verifyPassword,
} from "@gunk/shared";
import { clientIp, isHttps, loginOriginProblem, sameSecret } from "./auth";
import { type Ctx, indexStub, json, readJsonObject, unwrap } from "./context";
import { authenticate, type Authed, maybeAuthenticate, requireUser } from "./principals";

/** The device flow's poll interval, seconds (PLAN-AUTH §2.6). */
export const DEVICE_POLL_INTERVAL = 5;

export type SessionTeam = { id: string; slug: string; name: string; role: TeamRole };

export type SessionInfo = {
  authenticated: true;
  actor: string;
  user: UserRecord | null;
  teams: SessionTeam[];
  admin: boolean;
  scope: TokenScope;
  via: Principal["via"];
};

// ---------------------------------------------------------------------------
// Session

/** Who the caller is: the principal, the user record and their teams. */
export async function sessionInfo(c: Ctx, a: Authed, via: Principal["via"] = a.p.via): Promise<SessionInfo> {
  const index = indexStub(c.env);
  const [record, teams] = await Promise.all([
    a.p.uid ? c.state.principals.get(a.p.uid, () => index) : Promise.resolve(null),
    index.listTeams({}),
  ]);
  return {
    authenticated: true,
    actor: a.by.actor,
    user: record?.user ?? null,
    teams: teams.filter((t) => a.p.teams[t.id]).map((t) => ({ id: t.id, slug: t.slug, name: t.name, role: a.p.teams[t.id]! })),
    admin: a.p.admin,
    scope: a.p.scope,
    via,
  };
}

export async function sessionGet(c: Ctx): Promise<Response> {
  let a: Authed | null;
  try {
    a = await maybeAuthenticate(c);
  } catch (e) {
    if (e instanceof GunkError && e.code === "forbidden") return json({ authenticated: false });
    throw e;
  }
  return json(a ? await sessionInfo(c, a) : { authenticated: false });
}

/** `Set-Cookie` for a new session of `record`'s user. */
async function sessionCookie(c: Ctx, record: PrincipalRecord): Promise<string> {
  const value = await signSession(await c.key(), {
    uid: record.user.id,
    version: record.sessionVersion,
    expiresAtMs: Date.now() + LIMITS.sessionTtlMs,
  });
  return sessionSetCookie(value, { secure: isHttps(c.origin), maxAgeSeconds: LIMITS.sessionTtlMs / 1000 });
}

/** Signs `uid` in: a cookie for their current session version, last_login_at, and the SessionInfo body. */
export async function signIn(c: Ctx, uid: string, via: Principal["via"]): Promise<Response> {
  const index = indexStub(c.env);
  const record = await c.state.principals.get(uid, () => index, { fresh: true });
  if (!record) throw new GunkError("forbidden", "this account is disabled");
  c.exec.waitUntil(index.updateUser(uid, { lastLoginAt: new Date().toISOString() }).catch(() => {}));
  const p: Principal = {
    uid,
    name: record.user.name,
    admin: record.user.role === "admin",
    teams: record.teams,
    scope: record.user.role === "admin" ? "admin" : "rw",
    via: "session",
  };
  const info = await sessionInfo(c, { p, by: { actor: `user:${uid}`, name: p.name } }, via);
  return json(info, 200, { "Set-Cookie": await sessionCookie(c, record) });
}

export async function sessionLogout(c: Ctx): Promise<Response> {
  const problem = loginOriginProblem(c.request, c.origin);
  if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
  if (c.url.searchParams.get("all") === "1") {
    const a = await authenticate(c);
    const uid = requireUser(a.p);
    unwrap(await indexStub(c.env).updateUser(uid, { revokeSessions: true }));
    c.state.principals.forget(uid);
  }
  return json({ authenticated: false }, 200, { "Set-Cookie": sessionClearCookie({ secure: isHttps(c.origin) }) });
}

function rateLimited(): Response {
  return errorResponse("rate_limited", "too many attempts; wait a minute", {
    headers: { "Retry-After": "60", "Cache-Control": "private, no-store" },
  });
}

function publicOriginCheck(c: Ctx): void {
  const problem = loginOriginProblem(c.request, c.origin);
  if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
}

/**
 * POST /api/auth/login (and /api/session). With an email: that user's
 * password. Without: OWNER_PASSWORD, while it is set, as usr_owner (§2.4).
 * A missing user is checked against a dummy hash, so timing doesn't tell.
 */
export async function login(c: Ctx): Promise<Response> {
  publicOriginCheck(c);
  const b = await readJsonObject(c.request);
  const { password, email } = b;
  if (typeof password !== "string") throw new GunkError("bad_request", "password is required");
  if (email !== undefined && (typeof email !== "string" || !email.trim())) throw new GunkError("bad_request", "email must be a string");
  const index = indexStub(c.env);
  type Outcome = { uid: string; via: Principal["via"] } | "wrong" | "disabled";
  const outcome = await c.state.logins.attempt(clientIp(c.request), async (): Promise<Outcome> => {
    if (typeof email === "string") {
      const found = await index.loginLookup(normalizeEmail(email));
      const right = (await verifyPassword(password, found?.passwordHash ?? DUMMY_PASSWORD_HASH)).ok;
      if (!found || !found.passwordHash || !right) return "wrong";
      return found.status === "active" ? { uid: found.uid, via: "session" } : "disabled";
    }
    const legacy = c.env.OWNER_PASSWORD;
    if (!legacy || !(await sameSecret(password, legacy))) return "wrong";
    return { uid: LEGACY_OWNER_ID, via: "legacy_password" };
  });
  if (outcome === null) return rateLimited();
  if (outcome === "wrong") throw new GunkError("unauthorized", email !== undefined ? "wrong email or password" : "wrong password");
  if (outcome === "disabled") throw new GunkError("forbidden", "this account is disabled");
  return signIn(c, outcome.uid, outcome.via);
}

// ---------------------------------------------------------------------------
// Invites and registration (§2.4)

async function inviteFrom(v: unknown): Promise<{ id: string; secretHash: string }> {
  const code = typeof v === "string" ? parseInviteCode(v.trim()) : null;
  if (!code) throw new GunkError("bad_request", "invite must be the code from the invite link");
  return { id: code.id, secretHash: await hashInviteSecret(code.secret) };
}

export async function invitePreview(c: Ctx): Promise<Response> {
  publicOriginCheck(c);
  const b = await readJsonObject(c.request);
  const { id, secretHash } = await inviteFrom(b.invite);
  const r = unwrap(await indexStub(c.env).peekInvite(id, secretHash));
  const { invite } = r;
  return json({ kind: invite.kind, email: invite.email, role: invite.role, teamName: r.teamName, expiresAt: invite.expiresAt });
}

export async function register(c: Ctx): Promise<Response> {
  publicOriginCheck(c);
  const b = await readJsonObject(c.request);
  const { id, secretHash } = await inviteFrom(b.invite);
  if (typeof b.password !== "string") throw new GunkError("bad_request", "password is required");
  const problem = passwordProblem(b.password);
  if (problem) throw new GunkError("bad_request", problem);
  const password = b.password;
  const index = indexStub(c.env);
  const redeemed = await c.state.logins.attempt(clientIp(c.request), async () => {
    const peek = unwrap(await index.peekInvite(id, secretHash));
    const now = new Date().toISOString();
    if (peek.invite.kind === "reset") return unwrap(await index.redeemInvite({ id, secretHash, passwordHash: await hashPassword(password), now }));
    // Check the cheap fields before spending PBKDF2 on the password.
    if (typeof b.name !== "string" || !b.name.trim()) throw new GunkError("bad_request", "name is required");
    if (b.email !== undefined && typeof b.email !== "string") throw new GunkError("bad_request", "email must be a string");
    const email = typeof b.email === "string" && b.email.trim() ? normalizeEmail(b.email) : peek.invite.email;
    if (!email) throw new GunkError("bad_request", "email is required");
    const passwordHash = await hashPassword(password);
    return unwrap(
      await index.redeemInvite({ id, secretHash, user: { email, name: b.name, role: peek.invite.role, passwordHash }, now }),
    );
  });
  if (redeemed === null) return rateLimited();
  c.state.principals.forget(redeemed.user.id);
  return signIn(c, redeemed.user.id, "session");
}

// ---------------------------------------------------------------------------
// CLI device flow (§2.6)

export async function deviceStart(c: Ctx): Promise<Response> {
  publicOriginCheck(c);
  if (!c.state.devices.hit(clientIp(c.request))) return rateLimited();
  const b = await readJsonObject(c.request);
  if (typeof b.clientName !== "string" || !b.clientName.trim()) throw new GunkError("bad_request", "clientName is required");
  const scope = b.scope ?? "rw";
  if (scope !== "admin" && scope !== "rw" && scope !== "ro") throw new GunkError("bad_request", "scope must be admin, rw or ro");
  const index = indexStub(c.env);
  const deviceCode = mintDeviceCode();
  const deviceHash = await hashDeviceCode(deviceCode);
  const expiresAt = new Date(Date.now() + LIMITS.deviceCodeTtlMs).toISOString();
  const ip = clientIp(c.request);
  for (let attempt = 0; ; attempt++) {
    const userCode = mintUserCode();
    const r = await index.createDevice({ deviceHash, userCode, clientName: b.clientName.trim().slice(0, 100), scope, ip: ip === "shared" ? null : ip, expiresAt });
    if (r.ok) {
      return json({
        deviceCode,
        userCode,
        verificationUrl: `${c.origin}/_/device?code=${userCode}`,
        interval: DEVICE_POLL_INTERVAL,
        expiresIn: Math.round(LIMITS.deviceCodeTtlMs / 1000),
      });
    }
    if (r.error.code !== "conflict" || attempt >= 4) unwrap(r);
  }
}

export async function deviceToken(c: Ctx): Promise<Response> {
  publicOriginCheck(c);
  const b = await readJsonObject(c.request);
  if (typeof b.deviceCode !== "string" || !b.deviceCode) throw new GunkError("bad_request", "deviceCode is required");
  const r = await indexStub(c.env).pollDevice(await hashDeviceCode(b.deviceCode));
  const poll = r.ok ? r.value : { status: "expired" as const };
  switch (poll.status) {
    case "done":
      return json({ token: poll.token, user: poll.user });
    case "pending":
      throw new GunkError("bad_request", "waiting for approval", { reason: "authorization_pending" });
    case "slow_down":
      throw new GunkError("bad_request", "polling too fast", { reason: "slow_down", interval: DEVICE_POLL_INTERVAL });
    case "denied":
      throw new GunkError("bad_request", "the request was denied", { reason: "denied" });
    case "expired":
      throw new GunkError("bad_request", "this code expired or was already used", { reason: "expired" });
  }
}

/** Throws forbidden unless the request came with a browser session (not a bearer token). */
function requireCookieSession(a: Authed, what: string): void {
  if (a.p.via !== "session" && a.p.via !== "legacy_password") throw new GunkError("forbidden", `${what} needs a browser session, not a token`);
}

export async function deviceApprove(c: Ctx, a: Authed): Promise<Response> {
  // A token approving a device would mint a token from a token (an ro one could even
  // mint an rw one): only a signed-in browser may, as PLAN-AUTH §2.6 has it.
  requireCookieSession(a, "approving a device");
  const uid = requireUser(a.p);
  const b = await readJsonObject(c.request);
  const userCode = typeof b.userCode === "string" ? normalizeUserCode(b.userCode) : null;
  if (!userCode) throw new GunkError("bad_request", 'userCode must look like "BCDF-GHJK"');
  const index = indexStub(c.env);
  if (b.approve === undefined) return json({ device: unwrap(await index.peekDevice(userCode)) });
  if (typeof b.approve !== "boolean") throw new GunkError("bad_request", "approve must be a boolean");
  if (a.p.scope === "ro") throw new GunkError("read_only", "this token is read-only");
  const decision = b.approve ? { approve: true as const, uid, admin: a.p.admin && a.p.scope === "admin" } : { approve: false as const };
  return json({ device: unwrap(await index.approveDevice(userCode, decision)) });
}

// ---------------------------------------------------------------------------
// The signed-in user

export async function mePatch(c: Ctx, a: Authed): Promise<Response> {
  const uid = requireUser(a.p);
  const b = await readJsonObject(c.request);
  const index = indexStub(c.env);
  const patch: { name?: string; email?: string | null } = {};
  if (b.name !== undefined) {
    if (typeof b.name !== "string") throw new GunkError("bad_request", "name must be a string");
    patch.name = b.name;
  }
  const current = await c.state.principals.get(uid, () => index, { fresh: true });
  if (!current) throw new GunkError("unauthorized", "authentication required");
  if (b.email !== undefined) {
    if (b.email !== null && typeof b.email !== "string") throw new GunkError("bad_request", "email must be a string or null");
    const email = b.email === null || !b.email.trim() ? null : normalizeEmail(b.email);
    // Sending the email unchanged (the profile form does) is not a change.
    if (email !== current.user.email) patch.email = email;
  }
  let pw: { current?: unknown; next: string } | null = null;
  if (b.password !== undefined) {
    const v = b.password as { current?: unknown; next?: unknown } | null;
    if (typeof v !== "object" || v === null || typeof v.next !== "string") throw new GunkError("bad_request", "password must be { current?, next }");
    const problem = passwordProblem(v.next);
    if (problem) throw new GunkError("bad_request", problem);
    pw = { current: v.current, next: v.next };
  }
  // Email and password are how an account is recovered and signed in to: a token
  // (which may have leaked, or be a script's) can't change them, only the browser.
  if (patch.email !== undefined) requireCookieSession(a, "changing your email");
  if (pw) requireCookieSession(a, "changing your password");

  // The current password, checked once (rate-limited) for whatever needs it.
  const stored = patch.email !== undefined || pw ? await index.passwordHashOf(uid) : null;
  if (stored !== null) {
    const given = pw ? pw.current : b.currentPassword;
    if (typeof given !== "string" || !given) throw new GunkError("forbidden", "the current password is required");
    const right = await c.state.logins.attempt(clientIp(c.request), async () => (await verifyPassword(given, stored)).ok);
    if (right === null) return rateLimited();
    if (!right) throw new GunkError("forbidden", "the current password is wrong");
  }
  if (patch.name !== undefined || patch.email !== undefined) unwrap(await index.updateUser(uid, patch));

  const headers: Record<string, string> = {};
  if (pw) {
    unwrap(await index.setPassword(uid, await hashPassword(pw.next)));
    c.state.principals.forget(uid);
    // Every other session is logged out; keep this one.
    const record = await c.state.principals.get(uid, () => index, { fresh: true });
    if (record) headers["Set-Cookie"] = await sessionCookie(c, record);
  }
  c.state.principals.forget(uid);
  const record = await c.state.principals.get(uid, () => index, { fresh: true });
  if (!record) throw new GunkError("unauthorized", "authentication required");
  return json({ user: record.user }, 200, headers);
}

export async function meUnlink(c: Ctx, a: Authed, provider: string): Promise<Response> {
  const uid = requireUser(a.p);
  const r = unwrap(await indexStub(c.env).unlinkIdentity(uid, provider));
  c.state.principals.forget(uid);
  return json(r);
}

// ---------------------------------------------------------------------------

/** GET /api/auth/providers: what the login page offers. */
export async function providers(c: Ctx): Promise<Response> {
  const settings = await (indexStub(c.env) as IndexDORpc).getSettings();
  return json({
    github: !!c.env.GITHUB_CLIENT_ID,
    password: true,
    legacyPassword: !!c.env.OWNER_PASSWORD,
    orgName: settings.orgName,
  });
}

