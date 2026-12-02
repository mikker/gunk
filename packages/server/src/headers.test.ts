import { expect, test } from "bun:test";
import { ARTIFACT_HEADERS, artifactPreflight, isArtifactPath, withArtifactHeaders, withHeaders } from "./headers";

test("artifact paths are /c and /s only", () => {
  for (const p of ["/c", "/c/", "/c/x/y", "/s", "/s/abc/"]) expect(isArtifactPath(p)).toBe(true);
  for (const p of ["/", "/cx", "/sdk", "/_/c", "/api/c", "/_sdk.js"]) expect(isArtifactPath(p)).toBe(false);
});

test("withArtifactHeaders sets the full set and overrides what's there", async () => {
  const r = withArtifactHeaders(new Response("x", { headers: { "Cache-Control": "public, max-age=999", "Content-Type": "text/html" } }));
  for (const [k, v] of Object.entries(ARTIFACT_HEADERS)) expect(r.headers.get(k)).toBe(v);
  expect(r.headers.get("content-type")).toBe("text/html");
  expect(await r.text()).toBe("x");
});

test("withHeaders copies a response whose headers are immutable", async () => {
  const frozen = Response.redirect("https://x.test/a", 301);
  const r = withHeaders(frozen, { "X-A": "1" });
  expect(r.status).toBe(301);
  expect(r.headers.get("x-a")).toBe("1");
  expect(r.headers.get("location")).toBe("https://x.test/a");
});

test("preflight is 204 with the sandbox set", () => {
  const r = artifactPreflight();
  expect(r.status).toBe(204);
  expect(r.headers.get("access-control-allow-origin")).toBe("*");
  expect(r.headers.get("content-security-policy")).toContain("sandbox");
});
