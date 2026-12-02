import { expect, test } from "bun:test";
import { type ApiTokenRecord, hashApiToken, LIMITS, mintApiToken } from "@toilet/shared";
import {
  attribution,
  BOOTSTRAP_ACTOR,
  clientIp,
  createRateLimiter,
  createTokenVerifier,
  guestActor,
  loginOriginProblem,
  sameOriginProblem,
  type TokenIndex,
} from "./auth";

const url = new URL("https://gunk.test/api/items");
const req = (method: string, headers: Record<string, string>) => new Request(url, { method, headers });

test("cookie API requests need Sec-Fetch-Site: same-origin", () => {
  expect(sameOriginProblem(req("GET", {}), url)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "cross-site" }), url)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "same-site" }), url)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "same-origin" }), url)).toBeNull();
});

test("cookie API requests need an exact Origin, never null", () => {
  const so = { "Sec-Fetch-Site": "same-origin" };
  expect(sameOriginProblem(req("POST", so), url)).toContain("Origin");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "null" }), url)).toContain("opaque");
  expect(sameOriginProblem(req("GET", { ...so, Origin: "null" }), url)).toContain("opaque");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "http://gunk.test" }), url)).toContain("mismatch");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "https://gunk.test.evil" }), url)).toContain("mismatch");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "https://gunk.test" }), url)).toBeNull();
});

test("login allows non-browser clients but not cross-site browsers", () => {
  expect(loginOriginProblem(req("POST", {}), url)).toBeNull();
  expect(loginOriginProblem(req("POST", { "Sec-Fetch-Site": "cross-site" }), url)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { Origin: "null" }), url)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { Origin: "https://evil.test" }), url)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { "Sec-Fetch-Site": "same-origin", Origin: "https://gunk.test" }), url)).toBeNull();
});

test("rate limiter: 5 per window per key", () => {
  let t = 0;
  const rl = createRateLimiter(5, 60_000, () => t);
  for (let i = 0; i < 5; i++) expect(rl.hit("a")).toBe(true);
  expect(rl.hit("a")).toBe(false);
  expect(rl.hit("b")).toBe(true);
  t = 60_000;
  expect(rl.hit("a")).toBe(true);
});

test("client IP prefers CF-Connecting-IP, then the last X-Forwarded-For hop", () => {
  expect(clientIp(req("GET", { "CF-Connecting-IP": "1.1.1.1", "X-Forwarded-For": "2.2.2.2" }))).toBe("1.1.1.1");
  expect(clientIp(req("GET", { "X-Forwarded-For": "9.9.9.9, 2.2.2.2" }))).toBe("2.2.2.2");
  expect(clientIp(req("GET", {}))).toBe("unknown");
});

test("guest actors are keyed, per item and per client", async () => {
  const a = req("GET", { "CF-Connecting-IP": "1.1.1.1", "User-Agent": "UA" });
  const g1 = await guestActor("k", "item1", a);
  expect(g1).toMatch(/^guest:[0-9a-f]{8}$/);
  expect(await guestActor("k", "item1", a)).toBe(g1);
  expect(await guestActor("k", "item2", a)).not.toBe(g1);
  expect(await guestActor("k2", "item1", a)).not.toBe(g1);
  expect(await guestActor("k", "item1", req("GET", { "CF-Connecting-IP": "1.1.1.2", "User-Agent": "UA" }))).not.toBe(g1);
});

test("attribution takes well-formed harness and thread headers", () => {
  expect(attribution("owner", req("GET", {}), "web")).toEqual({ actor: "owner", harness: "web" });
  expect(attribution("token:x", req("GET", { "Toilet-Harness": "cli", "Toilet-Thread": "t-1" }))).toEqual({
    actor: "token:x",
    harness: "cli",
    thread: "t-1",
  });
  expect(attribution("token:x", req("GET", { "Toilet-Harness": "has space" }))).toEqual({ actor: "token:x" });
});

function fakeIndex(records: Map<string, ApiTokenRecord>) {
  const calls = { verify: 0, touch: [] as string[] };
  const index: TokenIndex = {
    async verifyToken(hash) {
      calls.verify++;
      return records.get(hash) ?? null;
    },
    async touchToken(id, at) {
      calls.touch.push(`${id}@${at}`);
    },
  };
  return { index, calls };
}

test("bearer: bootstrap is admin, unknown is null, known tokens are cached for 60 s", async () => {
  let t = Date.parse("2026-06-01T00:00:00Z");
  const v = createTokenVerifier(() => t);
  const token = mintApiToken();
  const rec: ApiTokenRecord = { id: "tok_1", name: "ci", scope: "ro", actor: "token:ci", createdAt: "", lastUsedAt: null };
  const { index, calls } = fakeIndex(new Map([[await hashApiToken(token), rec]]));
  const waits: Promise<unknown>[] = [];
  const deps = { bootstrapToken: "ts_dev_boot", index: () => index, waitUntil: (p: Promise<unknown>) => void waits.push(p) };

  expect(await v.verify("ts_dev_boot", deps)).toEqual({ scope: "admin", actor: BOOTSTRAP_ACTOR, via: "bootstrap" });
  expect(await v.verify("nope", deps)).toBeNull();
  expect(calls.verify).toBe(0);

  expect(await v.verify(token, deps)).toEqual({ scope: "ro", actor: "token:ci", via: "token", tokenId: "tok_1" });
  await v.verify(token, deps);
  expect(calls.verify).toBe(1);
  expect(calls.touch.length).toBe(1);

  t += LIMITS.tokenCacheMs;
  await v.verify(token, deps);
  expect(calls.verify).toBe(2);
  expect(calls.touch.length).toBe(1); // at most once an hour

  t += LIMITS.tokenTouchIntervalMs;
  await v.verify(token, deps);
  expect(calls.touch.length).toBe(2);
  await Promise.all(waits);

  v.forget("tok_1");
  await v.verify(token, deps);
  expect(calls.verify).toBe(4);
});

test("bearer: unknown tokens are cached too", async () => {
  const v = createTokenVerifier(() => 0);
  const { index, calls } = fakeIndex(new Map());
  const deps = { bootstrapToken: "", index: () => index, waitUntil: () => {} };
  const token = mintApiToken();
  expect(await v.verify(token, deps)).toBeNull();
  expect(await v.verify(token, deps)).toBeNull();
  expect(calls.verify).toBe(1);
});
