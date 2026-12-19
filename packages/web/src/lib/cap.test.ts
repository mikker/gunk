import { expect, test } from "bun:test";
import { appUrl, isStale, REFRESH_AHEAD_MS, refreshDelay, wsUrl } from "./cap";

test("refreshDelay refreshes ahead of expiry, without spinning", () => {
  const now = 1_000_000;
  expect(refreshDelay(now + 60 * 60_000, now)).toBe(60 * 60_000 - REFRESH_AHEAD_MS);
  expect(refreshDelay(now + 60_000, now)).toBe(48_000);
  expect(refreshDelay(now + 1000, now)).toBe(5_000);
  expect(refreshDelay(now - 1000, now)).toBe(5_000);
});

test("isStale", () => {
  expect(isStale(10_000, 0)).toBe(true);
  expect(isStale(10 * 60_000, 0)).toBe(false);
});

test("wsUrl maps the capability root to a socket URL", () => {
  expect(wsUrl("https://gunk.work/c/abc/", "_yjs")).toBe("wss://gunk.work/c/abc/_yjs");
  expect(wsUrl("http://127.0.0.1:8787/c/abc/", "_ws?subscribe=data")).toBe("ws://127.0.0.1:8787/c/abc/_ws?subscribe=data");
});

test("a 404 from /open marks the capability gone, once, and stops it", async () => {
  const { Capability } = await import("./cap");
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ error: { code: "not_found", message: "no" } }), { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const cap = new Capability("x");
    let gone = 0;
    cap.onGone(() => gone++);
    await expect(cap.refresh()).rejects.toThrow();
    expect(cap.gone).toBe(true);
    expect(gone).toBe(1);
    await expect(cap.ensure()).rejects.toThrow();
    expect(calls).toBe(1); // no more /open calls once gone
  } finally {
    globalThis.fetch = real;
  }
});

test("onSocketClose: refresh on 4003, when stale, or after a few failures; else just retry", async () => {
  const { Capability, FAILURES_BEFORE_REFRESH } = await import("./cap");
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    const body = { url: `http://h/c/cap${calls}/`, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), role: "write" };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const cap = new Capability("x");
    // No capability yet: that's stale.
    await cap.onSocketClose(1006, 1);
    expect(calls).toBe(1);
    expect(cap.wsUrl("_yjs")).toBe("ws://h/c/cap1/_yjs");
    expect(cap.onSocketClose(1006, 1)).toBeNull();
    expect(cap.onSocketClose(null, FAILURES_BEFORE_REFRESH - 1)).toBeNull();
    await cap.onSocketClose(null, FAILURES_BEFORE_REFRESH);
    await cap.onSocketClose(4003, 1);
    expect(calls).toBe(3);
    expect(cap.wsUrl("_ws")).toBe("ws://h/c/cap3/_ws");
    cap.close();
  } finally {
    globalThis.fetch = real;
  }
});

test("appUrl: the relaunched app at its sub-path, never outside the new root", () => {
  const open = "https://gunk.test/c/eyJ9.AAAAAAAAAAAAAAAAAAAAAA/";
  expect(appUrl(open, null)).toBe(open);
  expect(appUrl(open, "/games/x.html?level=2")).toBe(`${open}games/x.html?level=2`);
  expect(appUrl(open, "/../../api/items")).toBe(open);
  expect(appUrl(open, "//evil.example/")).toBe(open);
  expect(() => appUrl("https://gunk.test/s/x.y/", null)).toThrow();
});
