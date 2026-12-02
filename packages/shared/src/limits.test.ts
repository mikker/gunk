import { expect, test } from "bun:test";
import { LIMITS, resolveLimits } from "./limits";

test("PLAN §2.4 defaults", () => {
  expect(LIMITS.bodyBytes).toBe(5 * 1024 * 1024);
  expect(LIMITS.dataBytes).toBe(2 * 1024 * 1024);
  expect(LIMITS.wsMessageBytes).toBe(512 * 1024);
  expect(LIMITS.yjsUpdateBytes).toBe(256 * 1024);
  expect(LIMITS.fileBytes).toBe(100 * 1024 * 1024);
  expect(LIMITS.itemBytes).toBe(500 * 1024 * 1024);
  expect(LIMITS.peersPerItem).toBe(64);
  expect(LIMITS.guestWritesPerSecond).toBe(30);
  expect(LIMITS.loginAttemptsPerMinute).toBe(5);
  expect(LIMITS.chunkBytes).toBeLessThan(1024 * 1024);
});

test("resolveLimits overrides", () => {
  expect(resolveLimits({ peersPerItem: 2 }).peersPerItem).toBe(2);
  expect(resolveLimits().dataBytes).toBe(LIMITS.dataBytes);
});
