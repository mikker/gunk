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
