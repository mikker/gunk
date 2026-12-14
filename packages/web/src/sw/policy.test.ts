import { describe, expect, test } from "bun:test";
import { cacheName, isCacheable, staleCaches, strategyFor, type RequestLike } from "./policy";

const ORIGIN = "https://goop.page";

function req(path: string, init: { method?: string; mode?: string; headers?: Record<string, string>; origin?: string } = {}): RequestLike {
  return {
    method: init.method ?? "GET",
    url: (init.origin ?? ORIGIN) + path,
    mode: init.mode ?? "cors",
    headers: new Headers(init.headers),
  };
}

describe("strategyFor", () => {
  test("page loads under /_/ go network-first to the shell", () => {
    for (const p of ["/_/", "/_/login?next=%2F_%2F", "/_/items/abc", "/_/index.html"]) {
      expect(strategyFor(req(p, { mode: "navigate" }), ORIGIN)).toBe("navigate");
    }
  });

  test("hashed bundles are cache-first; public files network-first", () => {
    expect(strategyFor(req("/_/assets/index-DlfvnJfD.js"), ORIGIN)).toBe("hashed");
    expect(strategyFor(req("/_/assets/index-C5pDTJBU.css"), ORIGIN)).toBe("hashed");
    expect(strategyFor(req("/_/favicon.svg"), ORIGIN)).toBe("static");
    expect(strategyFor(req("/_/manifest.webmanifest"), ORIGIN)).toBe("static");
    expect(strategyFor(req("/_/icons/icon-192.png"), ORIGIN)).toBe("static");
  });

  test("the API, MCP, the SDK and artifacts are never touched", () => {
    for (const p of [
      "/api/session",
      "/api/items",
      "/api/items/abc/text",
      "/mcp",
      "/_sdk.js",
      "/_",
      "/c/cap/index.html",
      "/c/cap/_data",
      "/c/cap/_ws",
      "/s/id.secret/_yjs",
      "/install.sh",
      "/cli/latest.json",
    ]) {
      expect(strategyFor(req(p), ORIGIN)).toBe("pass");
      expect(strategyFor(req(p, { mode: "navigate" }), ORIGIN)).toBe("pass");
    }
  });

  test("only GETs from our own origin", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      expect(strategyFor(req("/_/assets/a-1.js", { method }), ORIGIN)).toBe("pass");
    }
    expect(strategyFor(req("/_/assets/a-1.js", { origin: "https://evil.example" }), ORIGIN)).toBe("pass");
    expect(strategyFor({ method: "GET", url: "not a url", headers: new Headers() }, ORIGIN)).toBe("pass");
  });

  test("nothing with credentials in a header, ranges, query strings, or the worker itself", () => {
    expect(strategyFor(req("/_/assets/a-1.js", { headers: { Authorization: "Bearer x" } }), ORIGIN)).toBe("pass");
    expect(strategyFor(req("/_/", { mode: "navigate", headers: { Authorization: "Bearer x" } }), ORIGIN)).toBe("pass");
    expect(strategyFor(req("/_/assets/a-1.js", { headers: { Range: "bytes=0-1" } }), ORIGIN)).toBe("pass");
    expect(strategyFor(req("/_/favicon.svg?v=2"), ORIGIN)).toBe("pass");
    expect(strategyFor(req("/_/sw.js"), ORIGIN)).toBe("pass");
  });

  test("an extensionless non-navigation under /_/ is a route, not a file", () => {
    expect(strategyFor(req("/_/items/abc"), ORIGIN)).toBe("pass");
  });
});

describe("isCacheable", () => {
  const res = (status: number, headers: Record<string, string> = {}, type = "basic") => ({
    ok: status >= 200 && status < 300,
    status,
    type,
    headers: new Headers(headers),
  });

  test("a plain same-origin 200", () => {
    expect(isCacheable(res(200, { "Cache-Control": "public, max-age=31536000, immutable" }))).toBe(true);
    expect(isCacheable(res(200))).toBe(true);
  });

  test("not errors, partials, opaque or cross-origin responses", () => {
    expect(isCacheable(res(404))).toBe(false);
    expect(isCacheable(res(206))).toBe(false);
    expect(isCacheable(res(204))).toBe(false);
    expect(isCacheable(res(200, {}, "opaque"))).toBe(false);
    expect(isCacheable(res(200, {}, "cors"))).toBe(false);
  });

  test("not what asks not to be stored", () => {
    expect(isCacheable(res(200, { "Cache-Control": "private, no-store" }))).toBe(false);
    expect(isCacheable(res(200, { "Cache-Control": "no-store" }))).toBe(false);
    expect(isCacheable(res(200, { "Cache-Control": "Private" }))).toBe(false);
    expect(isCacheable(res(200, { Vary: "*" }))).toBe(false);
  });
});

test("staleCaches drops our old versions and leaves other caches alone", () => {
  const names = [cacheName("old1"), cacheName("new"), "someone-else", cacheName("old2")];
  expect(staleCaches(names, "new")).toEqual([cacheName("old1"), cacheName("old2")]);
});
