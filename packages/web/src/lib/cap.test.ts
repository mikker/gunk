import { expect, test } from "bun:test";
import { isStale, REFRESH_AHEAD_MS, refreshDelay, wsUrl } from "./cap";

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

test("capRole: view reads; edit and owner write", async () => {
  const { capRole } = await import("./cap");
  expect(capRole("read")).toBe("read");
  expect(capRole("view")).toBe("read");
  expect(capRole("write")).toBe("write");
  expect(capRole("edit")).toBe("write");
  expect(capRole("owner")).toBe("write");
});
