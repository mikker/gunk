// The fake GitHub behaves like the real one where the server depends on it.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { type FakeGithub, fakeGithubClient, s256, startFakeGithub } from "./fake-github";

let gh: FakeGithub;
const CALLBACK = "http://127.0.0.1:1/api/auth/github/callback";

beforeAll(async () => {
  gh = await startFakeGithub();
});
afterAll(() => gh.stop());
beforeEach(async () => {
  await gh.reset();
  await gh.addUser({
    id: 101,
    login: "octocat",
    name: "Mona Octocat",
    emails: [
      { email: "mona@example.com", verified: true, primary: true },
      { email: "unverified@example.com", verified: false },
    ],
    orgs: { "acme": "active", "pending-org": "pending" },
  });
});

/** Runs the authorize step; returns the redirect's query. */
async function authorize(extra: Record<string, string> = {}): Promise<URLSearchParams> {
  const q = new URLSearchParams({ client_id: gh.clientId, redirect_uri: CALLBACK, scope: "read:user user:email read:org", state: "st4te", ...extra });
  const res = await fetch(`${gh.url}/login/oauth/authorize?${q}`, { redirect: "manual" });
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("location")!);
  expect(`${loc.origin}${loc.pathname}`).toBe(CALLBACK);
  return loc.searchParams;
}

async function exchange(body: Record<string, string>, json = true): Promise<Record<string, string>> {
  const res = await fetch(`${gh.url}/login/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(json ? { Accept: "application/json" } : {}) },
    body: new URLSearchParams({ client_id: gh.clientId, client_secret: gh.clientSecret, ...body }).toString(),
  });
  expect(res.status).toBe(200);
  return json ? ((await res.json()) as Record<string, string>) : Object.fromEntries(new URLSearchParams(await res.text()));
}

const get = (path: string, token: string) => fetch(gh.url + path, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } });

test("the whole web flow with PKCE, then /user, /user/emails and org membership", async () => {
  await gh.as("octocat");
  const verifier = "v".repeat(50);
  const q = await authorize({ code_challenge: await s256(verifier), code_challenge_method: "S256" });
  expect(q.get("state")).toBe("st4te");
  const code = q.get("code")!;
  const t = await exchange({ code, code_verifier: verifier, redirect_uri: CALLBACK });
  expect(t.token_type).toBe("bearer");
  expect(t.access_token).toStartWith("gho_");

  expect(await (await get("/user", t.access_token!)).json()).toMatchObject({ id: 101, login: "octocat", name: "Mona Octocat", email: null });
  const emails = (await (await get("/user/emails", t.access_token!)).json()) as { email: string; verified: boolean }[];
  expect(emails.filter((e) => e.verified).map((e) => e.email)).toEqual(["mona@example.com"]);
  expect(await (await get("/user/memberships/orgs/acme", t.access_token!)).json()).toMatchObject({ state: "active", organization: { login: "acme" } });
  expect((await (await get("/user/memberships/orgs/pending-org", t.access_token!)).json()) as object).toMatchObject({ state: "pending" });
  expect((await get("/user/memberships/orgs/other", t.access_token!)).status).toBe(404);
  // GHES-style prefix
  expect((await get("/api/v3/user", t.access_token!)).status).toBe(200);
  expect(gh.log).toContain("GET /user/emails");
});

test("codes are single use, and checked against the verifier, client and redirect_uri", async () => {
  const verifier = "w".repeat(50);
  const challenge = await s256(verifier);
  const code = (await authorize({ login: "octocat", code_challenge: challenge, code_challenge_method: "S256" })).get("code")!;
  expect((await exchange({ code, code_verifier: "wrong" })).error).toBe("bad_verification_code");
  // the failed attempt used it up
  expect((await exchange({ code, code_verifier: verifier })).error).toBe("bad_verification_code");

  const code2 = (await authorize({ login: "octocat" })).get("code")!;
  expect((await exchange({ code: code2, client_secret: "nope" })).error).toBe("incorrect_client_credentials");
  const code3 = (await authorize({ login: "octocat" })).get("code")!;
  expect((await exchange({ code: code3, redirect_uri: "http://evil/cb" })).error).toBe("redirect_uri_mismatch");
  const code4 = (await authorize({ login: "octocat" })).get("code")!;
  const form = await exchange({ code: code4 }, false);
  expect(form.access_token).toStartWith("gho_");
});

test("no current user means access_denied; scopes gate emails and orgs; bad tokens are 401", async () => {
  const q = await authorize();
  expect(q.get("error")).toBe("access_denied");
  expect(q.get("state")).toBe("st4te");

  const code = (await authorize({ login: "octocat", scope: "read:user" })).get("code")!;
  const t = (await exchange({ code })).access_token!;
  expect((await get("/user", t)).status).toBe(200);
  expect((await get("/user/emails", t)).status).toBe(404);
  expect((await get("/user/memberships/orgs/acme", t)).status).toBe(403);
  expect((await get("/user", "gho_nope")).status).toBe(401);
});

test("the HTTP control client programs it from another process", async () => {
  const c = fakeGithubClient(gh.url);
  await c.addUser({ id: 7, login: "hubot", emails: [{ email: "hubot@example.com", verified: true, primary: true }] });
  await c.as("hubot");
  const code = (await authorize()).get("code")!;
  const t = (await exchange({ code })).access_token!;
  expect(((await (await get("/user", t)).json()) as { login: string }).login).toBe("hubot");
  await c.reset();
  expect((await authorize()).get("error")).toBe("access_denied");
});
