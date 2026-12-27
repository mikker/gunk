// GitHub sign-in (PLAN-AUTH §2.3): the OAuth web flow with PKCE, as two
// top-level navigations. Configured by GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET;
// GITHUB_BASE_URL and GITHUB_API_URL point it at GitHub Enterprise Server or a
// test fake. The GitHub access token is used for three reads and dropped.
//
//   GET /api/auth/github?return=/_/…&mode=login|link&invite=<code>   -> 302 to GitHub
//   GET /api/auth/github/callback?code&state                         -> 302 to `return`
//
// Errors land on /_/login?error=<reason> (or `return`?error=… when linking):
// state, github, not_invited, disabled, conflict, invite.

import {
  b64urlEncode,
  GunkError,
  hashInviteSecret,
  type IdentityRecord,
  normalizeEmail,
  OAUTH_COOKIE,
  OAUTH_COOKIE_MAX_AGE,
  oauthClearCookie,
  oauthSetCookie,
  parseInviteCode,
  randomBytes,
  readCookie,
  sha256,
  signOAuthState,
  timingSafeEqual,
  verifyOAuthState,
} from "@gunk/shared";
import { startSession } from "./api-auth";
import { isHttps } from "./auth";
import { type Ctx, indexStub } from "./context";
import { sessionUserId } from "./principals";

const PROVIDER = "github";
const DEFAULT_BASE = "https://github.com";
const DEFAULT_API = "https://api.github.com";
/** Each call to GitHub gets this long. */
const FETCH_TIMEOUT_MS = 10_000;

function config(c: Ctx): { clientId: string; secret: string; base: string; api: string } {
  const clientId = c.env.GITHUB_CLIENT_ID?.trim();
  if (!clientId) throw new GunkError("not_found", "GitHub sign-in is not configured");
  return {
    clientId,
    secret: c.env.GITHUB_CLIENT_SECRET ?? "",
    base: (c.env.GITHUB_BASE_URL?.trim() || DEFAULT_BASE).replace(/\/+$/, ""),
    api: (c.env.GITHUB_API_URL?.trim() || DEFAULT_API).replace(/\/+$/, ""),
  };
}

/** GitHub's authorize endpoint, where /api/auth/github sends the browser; undefined without GitHub sign-in. */
export function githubAuthorizeUrl(c: Ctx): string | undefined {
  return c.env.GITHUB_CLIENT_ID?.trim() ? authorizeUrl(config(c).base) : undefined;
}

function authorizeUrl(base: string): string {
  return `${base}/login/oauth/authorize`;
}

function redirectUri(c: Ctx): string {
  return `${c.origin}/api/auth/github/callback`;
}

/** A same-origin landing path under /_/, else /_/. */
export function safeReturn(v: string | null): string {
  if (!v || !v.startsWith("/_/") || v.includes("\\") || /[\u0000-\u001f]/.test(v)) return "/_/";
  return v;
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "private, no-store" });
  for (const k of cookies) headers.append("Set-Cookie", k);
  return new Response(null, { status: 302, headers });
}

function withError(path: string, reason: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(reason)}`;
}

// ---------------------------------------------------------------------------
// Start

export async function githubStart(c: Ctx): Promise<Response> {
  const cfg = config(c);
  const q = c.url.searchParams;
  const r = safeReturn(q.get("return"));
  const m = q.get("mode") === "link" ? "link" : "login";
  const secure = isHttps(c.origin);
  if (m === "link" && !(await sessionUserId(c))) return redirect(withError("/_/login", "state"), []);
  const invite = q.get("invite");
  const inv = invite && parseInviteCode(invite) ? invite : undefined;

  const s = b64urlEncode(randomBytes(16));
  const pv = b64urlEncode(randomBytes(32));
  const challenge = b64urlEncode(await sha256(pv));
  const x = Math.floor(Date.now() / 1000) + OAUTH_COOKIE_MAX_AGE;
  const cookie = await signOAuthState(await c.key(), inv ? { s, pv, r, m, x, inv } : { s, pv, r, m, x });

  const settings = await indexStub(c.env).getSettings();
  const scope = ["read:user", "user:email", ...(settings.allowedGithubOrgs.length > 0 ? ["read:org"] : [])].join(" ");
  const url = new URL(authorizeUrl(cfg.base));
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", redirectUri(c));
  url.searchParams.set("scope", scope);
  url.searchParams.set("state", s);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (m === "login") url.searchParams.set("allow_signup", "false");
  return redirect(url.toString(), [oauthSetCookie(cookie, { secure })]);
}

// ---------------------------------------------------------------------------
// Callback

type GitHubUser = { id: number; login: string; name: string | null };
type GitHubEmail = { email: string; verified: boolean; primary: boolean };

/** What we learned from GitHub, the token already dropped. */
export type GitHubProfile = {
  subject: string;
  login: string;
  name: string;
  /** Verified emails, normalized, the primary first. */
  emails: string[];
  /** Whether the user is an active member of one of the allowed orgs. */
  inAllowedOrg: boolean;
};

class OAuthFailure extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export async function githubCallback(c: Ctx): Promise<Response> {
  const cfg = config(c);
  const secure = isHttps(c.origin);
  const clear = oauthClearCookie({ secure });
  const state = await verifyOAuthState(await c.key(), readCookie(c.request.headers.get("Cookie"), OAUTH_COOKIE));
  const q = c.url.searchParams;
  const sent = q.get("state") ?? "";
  if (!state || !timingSafeEqual(sent, state.s)) return redirect(withError("/_/login", "state"), [clear]);
  const fail = (reason: string) => redirect(withError(state.m === "link" ? state.r : "/_/login", reason), [clear]);
  const code = q.get("code");
  if (!code) return fail("github"); // denied on GitHub, or a malformed callback

  try {
    const settings = await indexStub(c.env).getSettings();
    const profile = await fetchProfile(cfg, code, state.pv, redirectUri(c), settings.allowedGithubOrgs);
    const uid = await resolveUser(c, state, profile, settings);
    if (state.m === "link") return redirect(state.r, [clear]);
    const { cookie } = await startSession(c, uid);
    return redirect(state.r, [clear, cookie]);
  } catch (e) {
    if (e instanceof OAuthFailure) return fail(e.reason);
    if (e instanceof GunkError && e.code === "forbidden") return fail("disabled");
    if (e instanceof GunkError && e.code === "conflict") return fail("conflict");
    console.error("github sign-in failed", e);
    return fail("github");
  }
}

/**
 * Which user this GitHub account signs in as, in the order of §2.3: linking
 * mode, a linked identity, an invite, a verified email match, the allowlist.
 */
async function resolveUser(
  c: Ctx,
  state: { m: "login" | "link"; inv?: string },
  gh: GitHubProfile,
  settings: { signup: "invite" | "allowlist"; allowedEmailDomains: string[] },
): Promise<string> {
  const index = indexStub(c.env);
  const identity: Omit<IdentityRecord, "userId" | "createdAt"> = {
    provider: PROVIDER,
    subject: gh.subject,
    login: gh.login,
    email: gh.emails[0] ?? null,
  };
  const link = async (uid: string) => {
    const r = await index.linkIdentity({ ...identity, userId: uid });
    if (!r.ok) throw new OAuthFailure(r.error.code === "conflict" ? "conflict" : "github");
    // GitHub vouches for these addresses: the user's email, if among them, is verified now.
    await index.markEmailVerified(uid, gh.emails);
    c.state.principals.forget(uid);
    return uid;
  };

  // 1. Attach to the signed-in user.
  if (state.m === "link") {
    // A cross-site navigation from GitHub: the signed state is the CSRF check here, not Sec-Fetch-Site.
    const uid = await sessionUserId(c);
    if (!uid) throw new OAuthFailure("state");
    return link(uid);
  }
  // 2. A linked identity.
  const known = await index.findIdentity(PROVIDER, gh.subject);
  if (known) return known.userId;
  // 3. An invite, redeemed as a new user with this identity.
  const code = state.inv ? parseInviteCode(state.inv) : null;
  if (code) {
    const secretHash = await hashInviteSecret(code.secret);
    const peek = await index.peekInvite(code.id, secretHash);
    if (!peek.ok) throw new OAuthFailure("invite");
    if (peek.value.invite.kind === "join") {
      const lock = peek.value.invite.email;
      if (lock && !gh.emails.includes(lock)) throw new OAuthFailure("invite_email");
      const r = await index.redeemInvite({
        id: code.id,
        secretHash,
        user: { email: lock ?? gh.emails[0] ?? null, name: gh.name, role: peek.value.invite.role, passwordHash: null },
        identity,
        now: new Date().toISOString(),
      });
      if (!r.ok) throw new OAuthFailure(r.error.code === "conflict" ? "conflict" : "invite");
      return r.value.user.id;
    }
  }
  // 4. A verified email of an existing user whose email is verified too: link it. An
  // email a user only typed in (PATCH /api/me, an open invite) never attracts a
  // GitHub account, or anyone could claim a colleague's address before they sign in.
  for (const email of gh.emails) {
    const found = await index.verifiedEmailUser(email);
    if (found) {
      if (found.status !== "active") throw new OAuthFailure("disabled");
      return link(found.uid);
    }
  }
  // 5. Just-in-time, for an allowed org or email domain.
  const domainOk = gh.emails.some((e) => settings.allowedEmailDomains.includes(e.slice(e.lastIndexOf("@") + 1)));
  if (settings.signup === "allowlist" && (gh.inAllowedOrg || domainOk)) {
    const email = gh.emails.find((e) => settings.allowedEmailDomains.includes(e.slice(e.lastIndexOf("@") + 1))) ?? gh.emails[0] ?? null;
    const created = await index.createUser({ email, name: gh.name, role: "member", passwordHash: null });
    if (!created.ok) throw new OAuthFailure(created.error.code === "conflict" ? "conflict" : "github");
    return link(created.value.id);
  }
  // 6. Nobody asked them in.
  throw new OAuthFailure("not_invited");
}

// ---------------------------------------------------------------------------
// Talking to GitHub

async function gh(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("User-Agent", "gunk");
  if (!headers.has("Accept")) headers.set("Accept", "application/vnd.github+json");
  return fetch(url, { ...init, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

async function ghJson<T>(url: string, token: string): Promise<T> {
  const res = await gh(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new OAuthFailure("github");
  return (await res.json()) as T;
}

/** Exchanges the code, reads the user, their verified emails and (with an org allowlist) memberships. */
export async function fetchProfile(
  cfg: { clientId: string; secret: string; base: string; api: string },
  code: string,
  verifier: string,
  redirect_uri: string,
  allowedOrgs: string[],
): Promise<GitHubProfile> {
  const tokenRes = await gh(`${cfg.base}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.secret, code, redirect_uri, code_verifier: verifier }),
  });
  const tokenBody = (await tokenRes.json().catch(() => null)) as { access_token?: unknown } | null;
  const token = tokenRes.ok && typeof tokenBody?.access_token === "string" ? tokenBody.access_token : null;
  if (!token) throw new OAuthFailure("github");

  const [user, emails] = await Promise.all([
    ghJson<GitHubUser>(`${cfg.api}/user`, token),
    ghJson<GitHubEmail[]>(`${cfg.api}/user/emails`, token).catch(() => [] as GitHubEmail[]),
  ]);
  if (typeof user?.id !== "number" || typeof user.login !== "string") throw new OAuthFailure("github");
  const verified = (Array.isArray(emails) ? emails : [])
    .filter((e) => e && e.verified === true && typeof e.email === "string")
    .sort((a, b) => Number(b.primary) - Number(a.primary))
    .map((e) => normalizeEmail(e.email));

  let inAllowedOrg = false;
  for (const org of allowedOrgs) {
    const res = await gh(`${cfg.api}/user/memberships/orgs/${encodeURIComponent(org)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) continue;
    const m = (await res.json().catch(() => null)) as { state?: unknown } | null;
    if (m?.state === "active") {
      inAllowedOrg = true;
      break;
    }
  }
  return {
    subject: String(user.id),
    login: user.login,
    name: (typeof user.name === "string" && user.name.trim()) || user.login,
    emails: [...new Set(verified)],
    inAllowedOrg,
  };
}
