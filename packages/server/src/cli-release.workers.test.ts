// The public CLI release routes: /install.sh and /cli/… from R2.

import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://goop.test";

function call(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...init });
}

describe("CLI releases", () => {
  it("serves install.sh with the public origin baked in", async () => {
    const r = await call("/install.sh");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(r.headers.get("cache-control")).toBe("public, max-age=300");
    expect(r.headers.get("content-security-policy")).toBeNull();
    const text = await r.text();
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
    expect(text).toContain("GOOP_ORIGIN='https://goop.test'");
    expect(text).not.toContain("__ORIGIN__");
    expect((await call("/install.sh", { method: "POST" })).status).toBe(405);
  });

  it("serves latest.json uncached and release files immutable", async () => {
    expect((await call("/cli/latest.json")).status).toBe(404);
    await env.FILES.put("cli/latest.json", '{"version":"0.0.1"}');
    await env.FILES.put("cli/0.0.1/goop-linux-x64", "0123456789");
    const latest = await call("/cli/latest.json");
    expect(latest.status).toBe(200);
    expect(latest.headers.get("cache-control")).toBe("no-cache");
    expect(latest.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await latest.json()).toEqual({ version: "0.0.1" });

    const bin = await call("/cli/0.0.1/goop-linux-x64");
    expect(bin.status).toBe(200);
    expect(bin.headers.get("content-type")).toBe("application/octet-stream");
    expect(bin.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await bin.text()).toBe("0123456789");

    const part = await call("/cli/0.0.1/goop-linux-x64", { headers: { Range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("234");
    const head = await call("/cli/0.0.1/goop-linux-x64", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("10");

    const missing = await call("/cli/0.0.2/goop-linux-x64");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("private, no-store");
  });

  it("never reaches outside cli/", async () => {
    await env.FILES.put("items/secret/files/a.txt", "secret");
    await env.FILES.put("cli/latest.json", "{}");
    for (const p of [
      "/cli/0.0.1/..%2F..%2Fitems%2Fsecret%2Ffiles%2Fa.txt",
      "/cli/%2e%2e/items/secret/files/a.txt",
      "/cli/0.0.1/%2e%2e%2flatest.json",
      "/cli/..%2Fitems/secret",
      "/cli/0.0.1/goop-linux-x64%2F..%2F..%2Flatest.json",
      "/cli/items/secret",
      "/cli/0.0.1/a.txt",
    ]) {
      const r = await call(p);
      expect([p, r.status]).toEqual([p, 404]);
      expect(await r.text()).not.toContain("secret");
    }
  });
});
