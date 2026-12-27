import { expect, test } from "bun:test";
import { type ApiTokenRecord, hashApiToken, LIMITS, mintApiToken } from "@gunk/shared";
import {
  attribution,
  clientIp,
  createLoginGate,
  createRateLimiter,
  createTokenVerifier,
  guestActor,
  isHttps,
  loginOriginProblem,
  publicOrigin,
  sameOriginProblem,
  SHARED_CLIENT,
  type TokenIndex,
} from "./auth";

const url = new URL("https://gunk.test/api/items");
const req = (method: string, headers: Record<string, string>) => new Request(url, { method, headers });

const origin = url.origin;

test("cookie API requests: Sec-Fetch-Site, when sent, must be same-origin", () => {
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "cross-site" }), origin)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "same-site" }), origin)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "none" }), origin)).toContain("Sec-Fetch-Site");
  expect(sameOriginProblem(req("GET", { "Sec-Fetch-Site": "same-origin" }), origin)).toBeNull();
});

test("cookie API requests need an exact Origin, never null", () => {
  const so = { "Sec-Fetch-Site": "same-origin" };
  expect(sameOriginProblem(req("POST", so), origin)).toContain("Origin");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "null" }), origin)).toContain("opaque");
  expect(sameOriginProblem(req("GET", { ...so, Origin: "null" }), origin)).toContain("opaque");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "http://gunk.test" }), origin)).toContain("mismatch");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "https://gunk.test.evil" }), origin)).toContain("mismatch");
  expect(sameOriginProblem(req("POST", { ...so, Origin: "https://gunk.test" }), origin)).toBeNull();
});

test("without Sec-Fetch-Site (plain HTTP), Origin decides", () => {
  const plain = "http://gunk.lan:8080";
  expect(sameOriginProblem(req("GET", {}), plain)).toBeNull();
  expect(sameOriginProblem(req("HEAD", {}), plain)).toBeNull();
  expect(sameOriginProblem(req("POST", {}), plain)).toContain("Origin header required");
  expect(sameOriginProblem(req("DELETE", {}), plain)).toContain("Origin header required");
  expect(sameOriginProblem(req("POST", { Origin: plain }), plain)).toBeNull();
  expect(sameOriginProblem(req("PATCH", { Origin: "http://evil.lan:8080" }), plain)).toContain("mismatch");
  expect(sameOriginProblem(req("POST", { Origin: "null" }), plain)).toContain("opaque");
  expect(sameOriginProblem(req("GET", { Origin: "null" }), plain)).toContain("opaque");
});

test("login allows non-browser clients but not cross-site browsers", () => {
  expect(loginOriginProblem(req("POST", {}), origin)).toBeNull();
  expect(loginOriginProblem(req("POST", { "Sec-Fetch-Site": "cross-site" }), origin)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { Origin: "null" }), origin)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { Origin: "https://evil.test" }), origin)).not.toBeNull();
  expect(loginOriginProblem(req("POST", { "Sec-Fetch-Site": "same-origin", Origin: "https://gunk.test" }), origin)).toBeNull();
});

test("PUBLIC_ORIGIN overrides the request URL's origin; unset or blank derives it", () => {
  const behindProxy = new URL("http://127.0.0.1:8080/api/items");
  expect(publicOrigin(undefined, behindProxy)).toBe("http://127.0.0.1:8080");
  expect(publicOrigin("", behindProxy)).toBe("http://127.0.0.1:8080");
  expect(publicOrigin("  ", behindProxy)).toBe("http://127.0.0.1:8080");
  expect(publicOrigin("https://gunk.work", behindProxy)).toBe("https://gunk.work");
  expect(publicOrigin("https://Gunk.Work/", behindProxy)).toBe("https://gunk.work");
  expect(publicOrigin("http://gunk.lan:8080", behindProxy)).toBe("http://gunk.lan:8080");
  for (const bad of ["gunk.work", "ftp://gunk.work", "https://gunk.work/app", "javascript:alert(1)"]) {
    expect(() => publicOrigin(bad, behindProxy)).toThrow("PUBLIC_ORIGIN");
  }
  expect(isHttps("https://gunk.work")).toBe(true);
  expect(isHttps("http://gunk.work")).toBe(false);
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

function gate(perKey = 2, global = 4) {
  const waits: (() => void)[] = [];
  const slept: number[] = [];
  const g = createLoginGate({
    perKey,
    global,
    windowMs: 60_000,
    slowMs: 2_000,
    now: () => 0,
    sleep: (ms) => {
      slept.push(ms);
      return new Promise<void>((r) => waits.push(r));
    },
  });
  return { g, waits, slept };
}

test("login gate: under the limits, the password is checked at once", async () => {
  const { g, slept } = gate();
  expect(await g.attempt("a", async () => false)).toBe(false);
  expect(await g.attempt("a", async () => true)).toBe(true);
  expect(slept).toEqual([]);
});

test("login gate: over the limit, one attempt at a time is checked after the delay; the rest are refused", async () => {
  const { g, waits, slept } = gate();
  await g.attempt("a", async () => false);
  await g.attempt("a", async () => false);
  let checked = 0;
  const slow = g.attempt("a", async () => (checked++, true));
  expect(slept).toEqual([2_000]);
  expect(checked).toBe(0);
  // While the lane is busy, every other attempt is refused without a check, from any key.
  expect(await g.attempt("a", async () => (checked++, true))).toBeNull();
  expect(await g.attempt("b", async () => (checked++, true))).toBeNull();
  // ("b" was under its own limit but that last hit pushed the global window over.)
  waits.shift()!();
  // The owner, who knows the password, gets in despite the limit.
  expect(await slow).toBe(true);
  expect(checked).toBe(1);
  // The lane is free again.
  const next = g.attempt("a", async () => false);
  waits.shift()!();
  expect(await next).toBe(false);
});

test("login gate: the global window bounds guessing across forged client keys", async () => {
  const { g, slept } = gate(5, 3);
  for (let i = 0; i < 3; i++) expect(await g.attempt(`ip${i}`, async () => false)).toBe(false);
  expect(slept).toEqual([]);
  void g.attempt("ip-new", async () => false);
  expect(slept).toEqual([2_000]);
  expect(await g.attempt("ip-newer", async () => false)).toBeNull();
});

const cfReq = (headers: Record<string, string>, colo?: string) => {
  const r = req("GET", headers);
  if (colo !== undefined) Object.defineProperty(r, "cf", { value: { colo } });
  return r;
};

test("client IP: CF-Connecting-IP only on Cloudflare, else the last X-Forwarded-For hop, else shared", () => {
  expect(clientIp(cfReq({ "CF-Connecting-IP": "1.1.1.1", "X-Forwarded-For": "2.2.2.2" }, "AMS"))).toBe("1.1.1.1");
  // Off Cloudflare request.cf has no colo, so a client-sent CF-Connecting-IP is ignored.
  expect(clientIp(cfReq({ "CF-Connecting-IP": "1.1.1.1", "X-Forwarded-For": "2.2.2.2" }, ""))).toBe("2.2.2.2");
  expect(clientIp(cfReq({ "CF-Connecting-IP": "1.1.1.1" }))).toBe(SHARED_CLIENT);
  expect(clientIp(cfReq({ "X-Forwarded-For": "9.9.9.9, 2.2.2.2" }))).toBe("2.2.2.2");
  expect(clientIp(cfReq({ "X-Forwarded-For": " , " }))).toBe(SHARED_CLIENT);
  expect(clientIp(cfReq({}))).toBe(SHARED_CLIENT);
});

test("guest actors are keyed, per item and per client", async () => {
  const a = req("GET", { "X-Forwarded-For": "1.1.1.1", "User-Agent": "UA" });
  const g1 = await guestActor("k", "item1", a);
  expect(g1).toMatch(/^guest:[0-9a-f]{8}$/);
  expect(await guestActor("k", "item1", a)).toBe(g1);
  expect(await guestActor("k", "item2", a)).not.toBe(g1);
  expect(await guestActor("k2", "item1", a)).not.toBe(g1);
  expect(await guestActor("k", "item1", req("GET", { "X-Forwarded-For": "1.1.1.2", "User-Agent": "UA" }))).not.toBe(g1);
});

test("attribution takes well-formed harness and thread headers", () => {
  expect(attribution("owner", req("GET", {}), "web")).toEqual({ actor: "owner", harness: "web" });
  expect(attribution("token:x", req("GET", { "Gunk-Harness": "cli", "Gunk-Thread": "t-1" }))).toEqual({
    actor: "token:x",
    harness: "cli",
    thread: "t-1",
  });
  expect(attribution("token:x", req("GET", { "Gunk-Harness": "has space" }))).toEqual({ actor: "token:x" });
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
  const rec: ApiTokenRecord = {
    id: "tok_1",
    name: "ci",
    scope: "ro",
    actor: "token:ci",
    userId: "usr_owner",
    teamId: null,
    createdBy: "usr_owner",
    createdAt: "",
    expiresAt: null,
    lastUsedAt: null,
  };
  const { index, calls } = fakeIndex(new Map([[await hashApiToken(token), rec]]));
  const waits: Promise<unknown>[] = [];
  const deps = { bootstrapToken: "gk_dev_boot", index: () => index, waitUntil: (p: Promise<unknown>) => void waits.push(p) };

  expect(await v.verify("gk_dev_boot", deps)).toEqual({ via: "bootstrap" });
  expect(await v.verify("nope", deps)).toBeNull();
  expect(calls.verify).toBe(0);

  expect(await v.verify(token, deps)).toEqual({ via: "token", record: rec });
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

test("bearer: a cached token stops working at its expiry", async () => {
  let t = Date.parse("2026-06-01T00:00:00Z");
  const v = createTokenVerifier(() => t);
  const token = mintApiToken();
  const rec: ApiTokenRecord = {
    id: "tok_2",
    name: "soon",
    scope: "rw",
    actor: "user:usr_owner",
    userId: "usr_owner",
    teamId: null,
    createdBy: "usr_owner",
    createdAt: "",
    expiresAt: new Date(t + 1000).toISOString(),
    lastUsedAt: null,
  };
  const { index } = fakeIndex(new Map([[await hashApiToken(token), rec]]));
  const deps = { bootstrapToken: "", index: () => index, waitUntil: () => {} };
  expect(await v.verify(token, deps)).not.toBeNull();
  t += 1000;
  expect(await v.verify(token, deps)).toBeNull();
});
