// Users & teams helpers for the e2e tests (PLAN-AUTH §2, §4.1): sessions from
// a cookie, invites, registering, logging in, tokens, and the GitHub web flow
// through the fake GitHub (fake-github.ts).
//
// Every login-shaped request carries its own made-up client IP, so the login
// limiter (5 a minute per IP) doesn't throttle a suite that registers a few
// people; the global window (30 a minute) is still well above what one run does.

import { Api } from "./api";

let ipSeq = Math.floor(Math.random() * 200);

/** A fresh TEST-NET-3 address per call, as both X-Forwarded-For and CF-Connecting-IP. */
export function clientIpHeaders(): Record<string, string> {
  ipSeq = (ipSeq + 1) % 250;
  const ip = `203.0.113.${ipSeq + 1}`;
  return { "X-Forwarded-For": ip, "CF-Connecting-IP": ip };
}

/** What a browser sends on a same-origin fetch from the dashboard. */
export function sameOrigin(base: string): Record<string, string> {
  return { Origin: new URL(base).origin, "Sec-Fetch-Site": "same-origin" };
}

/** `name=value` of a Set-Cookie for `name`, or null. */
export function cookieFrom(res: Response, name: string): string | null {
  for (const c of res.headers.getSetCookie()) {
    const pair = c.split(";")[0]!;
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair;
  }
  return null;
}

/** Whether the server answers the users & teams routes (Lane A landed), from GET /api/auth/providers. */
export async function authProviders(base: string): Promise<{ status: number; body: Record<string, unknown> | null }> {
  try {
    const res = await fetch(`${base}/api/auth/providers`, { signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // not JSON
    }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

/** A logged-in browser, as far as /api is concerned: the session cookie plus same-origin headers. */
export class Session {
  constructor(
    readonly base: string,
    readonly cookie: string,
  ) {}

  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Cookie", this.cookie);
    for (const [k, v] of Object.entries(sameOrigin(this.base))) if (!headers.has(k)) headers.set(k, v);
    if (typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return fetch(this.base + path, { signal: AbortSignal.timeout(15_000), redirect: "manual", ...init, headers });
  }

  async json<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    // any (default T): tests probe response fields
    const res = await this.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  /** GET /api/session as this cookie. */
  async whoami(): Promise<any> {
    // any: the session shape is probed field by field
    return this.json("GET", "/api/session");
  }

  /** A new API token of this user, as an Api client. */
  async token(scope: "rw" | "ro" | "admin" = "rw", extra: Record<string, unknown> = {}): Promise<Api> {
    const r = await this.json<{ token: string }>("POST", "/api/tokens", { name: `e2e-${scope}-${rand()}`, scope, ...extra });
    return new Api(this.base, r.token);
  }
}

export function rand(): string {
  return Math.random().toString(36).slice(2, 8);
}

/** The `<inv_id>.<secret>` an invite URL carries in its fragment. */
export function inviteCode(url: string): string {
  const code = new URL(url).hash.slice(1);
  if (!code) throw new Error(`no invite code in ${url}`);
  return code;
}

/** POST /api/auth/login; the raw response (for status checks). */
export function loginResponse(base: string, email: string | undefined, password: string): Promise<Response> {
  return fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { ...sameOrigin(base), ...clientIpHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(email === undefined ? { password } : { email, password }),
    signal: AbortSignal.timeout(15_000),
  });
}

export async function login(base: string, email: string, password: string): Promise<Session> {
  const res = await loginResponse(base, email, password);
  const cookie = cookieFrom(res, "gunk_session");
  if (res.status !== 200 || !cookie) throw new Error(`login ${email} -> ${res.status}: ${await res.text()}`);
  return new Session(base, cookie);
}

export function registerResponse(base: string, body: { invite: string; name?: string; email?: string; password: string }): Promise<Response> {
  return fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { ...sameOrigin(base), ...clientIpHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
}

export async function register(base: string, body: { invite: string; name?: string; email?: string; password: string }): Promise<Session> {
  const res = await registerResponse(base, body);
  const cookie = cookieFrom(res, "gunk_session");
  if (res.status !== 200 || !cookie) throw new Error(`register ${body.email ?? ""} -> ${res.status}: ${await res.text()}`);
  return new Session(base, cookie);
}

export type Person = { session: Session; api: Api; id: string; email: string; password: string; name: string };

/** An invite from `admin` (any Api with the right), redeemed: a logged-in person with an rw token. */
export async function invitePerson(
  admin: Api,
  opts: { name: string; role?: "admin" | "member"; teamId?: string; teamRole?: "owner" | "member" },
): Promise<Person> {
  const email = `${opts.name.toLowerCase()}-${rand()}@e2e.test`;
  const password = `pw-${rand()}-${rand()}`;
  const inv = await admin.json<{ url: string }>("POST", "/api/invites", {
    email,
    role: opts.role ?? "member",
    ...(opts.teamId ? { teamId: opts.teamId, teamRole: opts.teamRole ?? "member" } : {}),
  });
  const session = await register(admin.base, { invite: inviteCode(inv.url), name: opts.name, email, password });
  const me = await session.whoami();
  const api = await session.token("rw");
  return { session, api, id: me.user.id, email, password, name: opts.name };
}

/** The team record from a create or get answer ({ team } or the team itself). */
export function teamOf(r: any): { id: string; slug: string; name: string } {
  // any: the answer's shape is { team } or the record
  return r?.team ?? r;
}

// ---------------------------------------------------------------------------
// GitHub web flow, by hand (no browser): server -> fake authorize -> callback

export type GithubResult = {
  /** Where the callback sent the browser. */
  location: string;
  /** The session cookie it set, if any. */
  session: Session | null;
};

/**
 * Starts `/api/auth/github` with `query`, signs in at the fake as `login`
 * (null: the fake's current user), and lands on the callback. `cookie`: a
 * session for mode=link. `tamper` may change the callback URL (e.g. its state).
 */
export async function githubFlow(
  base: string,
  login: string | null,
  opts: { query?: Record<string, string>; cookie?: string; tamper?: (callback: URL) => void } = {},
): Promise<GithubResult> {
  const q = new URLSearchParams({ return: "/_/", ...opts.query });
  const start = await fetch(`${base}/api/auth/github?${q}`, {
    redirect: "manual",
    headers: opts.cookie ? { Cookie: opts.cookie } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (start.status !== 302) throw new Error(`GET /api/auth/github -> ${start.status}: ${await start.text()}`);
  const oauth = cookieFrom(start, "gunk_oauth");
  if (!oauth) throw new Error("GET /api/auth/github set no gunk_oauth cookie");
  const authorize = new URL(start.headers.get("location")!);
  if (login) authorize.searchParams.set("login", login);
  const atGithub = await fetch(authorize, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  if (atGithub.status !== 302) throw new Error(`fake authorize -> ${atGithub.status}: ${await atGithub.text()}`);
  const callback = new URL(atGithub.headers.get("location")!);
  opts.tamper?.(callback);
  const cookies = [oauth, ...(opts.cookie ? [opts.cookie] : [])].join("; ");
  const done = await fetch(callback, { redirect: "manual", headers: { Cookie: cookies, ...clientIpHeaders() }, signal: AbortSignal.timeout(15_000) });
  if (done.status !== 302) throw new Error(`callback -> ${done.status}: ${await done.text()}`);
  const session = cookieFrom(done, "gunk_session");
  return { location: done.headers.get("location")!, session: session ? new Session(base, session) : null };
}
