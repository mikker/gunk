// Helpers for the Worker's HTTP tests (*.workers.test.ts in the `worker`
// project): requests from their own client IPs, invites and users, teams and
// items, and a fake GitHub answered by swapping globalThis.fetch (the Worker
// runs in the test's isolate).

import { env, SELF } from "cloudflare:test";
import type { OwnerItemMeta, UserRecord } from "@gunk/shared";
import { expect } from "vitest";

export const ORIGIN = "https://gunk.test";
export const admin = { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}` };
export const browser = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" };

let ip = 0;
/** Each call from its own client IP, so the login limiter (5 a minute per client) never trips across tests. */
export function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const addr = `10.0.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;
  headers.set("CF-Connecting-IP", addr);
  headers.set("X-Forwarded-For", addr);
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...init, headers });
}

export async function body<T>(r: Response, status = 200): Promise<T> {
  const text = await r.text();
  expect([r.status, text]).toEqual([status, text]);
  return JSON.parse(text) as T;
}

export const post = (path: string, json: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: "POST", headers: { ...browser, ...headers }, body: JSON.stringify(json) });

let n = 0;
export const unique = (p: string) => `${p}${Date.now().toString(36)}${n++}`;

/** A cookie header from a response's Set-Cookie. */
export function cookieOf(r: Response): Record<string, string> {
  const sc = r.headers.get("set-cookie")!;
  return { Cookie: sc.split(";")[0]!, ...browser };
}

/** Admin creates an invite; the invitee registers with a password. Returns their cookie and record. */
export async function newUser(opts: { team?: string; teamRole?: "owner" | "member"; role?: "admin" | "member" } = {}) {
  const email = `${unique("u")}@example.com`;
  const inv = await body<{ url: string }>(
    await post("/api/invites", { email, ...(opts.team ? { team: opts.team, teamRole: opts.teamRole ?? "member" } : {}), ...(opts.role ? { role: opts.role } : {}) }, admin),
    201,
  );
  const code = inv.url.split("#")[1]!;
  const r = await post("/api/auth/register", { invite: code, name: `Name ${email.slice(0, 6)}`, password: "correct horse battery" });
  const info = await body<{ user: UserRecord }>(r);
  return { email, cookie: cookieOf(r), user: info.user, code };
}

export async function newTeam(slug = unique("t")): Promise<{ id: string; slug: string }> {
  return (await body<{ team: { id: string; slug: string } }>(await post("/api/teams", { slug, name: `Team ${slug}` }, admin), 201)).team;
}

export async function createItem(headers: Record<string, string>, json: Record<string, unknown> = {}): Promise<OwnerItemMeta> {
  return (await body<{ item: OwnerItemMeta }>(await post("/api/items", { title: "T", ...json }, headers), 201)).item;
}

export const status = async (path: string, init: RequestInit) => (await call(path, init)).status;

/** A fresh number for fake GitHub IDs and names. */
export const next = () => n++;

const realFetch = globalThis.fetch;
/** Puts the real fetch back: `afterEach(restoreFetch)` in a file that fakes GitHub. */
export function restoreFetch(): void {
  globalThis.fetch = realFetch;
}

export type FakeGitHubUser = { id: number; login: string; name: string; emails: { email: string; verified: boolean; primary: boolean }[]; orgs?: string[] };

/** Answers the OAuth token exchange and the three API reads for `user`. */
export function fakeGitHub(user: FakeGitHubUser) {
  const seen: { verifier?: string; redirectUri?: string } = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin === env.GITHUB_BASE_URL && url.pathname === "/login/oauth/access_token") {
      const b = (await req.json()) as { code: string; code_verifier: string; client_secret: string; redirect_uri: string };
      seen.verifier = b.code_verifier;
      seen.redirectUri = b.redirect_uri;
      if (b.code !== "good-code" || b.client_secret !== env.GITHUB_CLIENT_SECRET) return Response.json({ error: "bad_verification_code" });
      return Response.json({ access_token: "gho_fake" });
    }
    if (url.origin === env.GITHUB_API_URL) {
      if (req.headers.get("Authorization") !== "Bearer gho_fake") return new Response("no", { status: 401 });
      if (url.pathname === "/user") return Response.json({ id: user.id, login: user.login, name: user.name });
      if (url.pathname === "/user/emails") return Response.json(user.emails);
      const m = /^\/user\/memberships\/orgs\/(.+)$/.exec(url.pathname);
      if (m) return user.orgs?.includes(decodeURIComponent(m[1]!)) ? Response.json({ state: "active" }) : new Response("{}", { status: 404 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  return seen;
}

/** Runs the flow from /api/auth/github to the callback; returns the callback's response. */
export async function githubFlow(query: string, headers: Record<string, string> = {}, code = "good-code"): Promise<Response> {
  const start = await call(`/api/auth/github?${query}`, { headers: { "Sec-Fetch-Site": "same-origin", ...headers } });
  expect(start.status).toBe(302);
  const to = new URL(start.headers.get("location")!);
  expect(`${to.origin}${to.pathname}`).toBe(`${env.GITHUB_BASE_URL}/login/oauth/authorize`);
  expect(to.searchParams.get("code_challenge_method")).toBe("S256");
  const state = to.searchParams.get("state")!;
  const oauthCookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const cookie = [oauthCookie, headers.Cookie].filter(Boolean).join("; ");
  return call(`/api/auth/github/callback?code=${code}&state=${state}`, { headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site" } });
}

export const location = (r: Response) => r.headers.get("location")!;
