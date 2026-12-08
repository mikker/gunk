import { expect, test } from "bun:test";
import type { Opened } from "./api";
import { capCache, FRAME_W, limiter, previewScale } from "./preview";

test("previewScale fits the desktop frame to the box", () => {
  expect(previewScale(FRAME_W)).toBe(1);
  expect(previewScale(FRAME_W / 4)).toBe(0.25);
  expect(previewScale(0)).toBe(0);
});

test("limiter runs at most max tasks at once, in order", async () => {
  const run = limiter(2);
  const started: number[] = [];
  const finish: (() => void)[] = [];
  const all = [0, 1, 2, 3].map((i) =>
    run(() => {
      started.push(i);
      return new Promise<number>((r) => finish.push(() => r(i)));
    }),
  );
  await Promise.resolve();
  expect(started).toEqual([0, 1]);
  finish[1]!();
  await new Promise((r) => setTimeout(r, 0));
  expect(started).toEqual([0, 1, 2]);
  finish[0]!();
  await new Promise((r) => setTimeout(r, 0));
  expect(started).toEqual([0, 1, 2, 3]);
  finish[2]!();
  finish[3]!();
  expect(await Promise.all(all)).toEqual([0, 1, 2, 3]);
});

test("limiter frees the slot of a task that fails", async () => {
  const run = limiter(1);
  await expect(run(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await run(() => Promise.resolve(7))).toBe(7);
});

test("capCache mints once per item while the capability is fresh", async () => {
  let now = 0;
  const calls: string[] = [];
  const open = async (id: string): Promise<Opened> => {
    calls.push(id);
    return { url: `/c/${id}-${calls.length}/`, expiresAt: new Date(now + 3_600_000).toISOString(), role: "read" };
  };
  const get = capCache(open, () => now);
  expect(await get("a")).toBe("/c/a-1/");
  expect(await get("a")).toBe("/c/a-1/");
  expect(await get("b")).toBe("/c/b-2/");
  now += 3_600_000 - 30_000; // within a minute of expiry: mint again
  expect(await get("a")).toBe("/c/a-3/");
  expect(calls).toEqual(["a", "b", "a"]);
});

test("capCache forgets a failed mint", async () => {
  let fail = true;
  const open = async (id: string): Promise<Opened> => {
    if (fail) throw new Error("down");
    return { url: `/c/${id}/`, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), role: "read" };
  };
  const get = capCache(open);
  await expect(get("a")).rejects.toThrow("down");
  fail = false;
  expect(await get("a")).toBe("/c/a/");
});
