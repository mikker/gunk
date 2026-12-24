import { describe, expect, spyOn, test } from "bun:test";
import { OPEN_FAILURES_KEY, openRetryMs, openWithBackoff } from "./agent-open";

function fakeStorage() {
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    kv,
    alarm: () => alarm,
    storage: {
      get: async <T>(key: string) => kv.get(key) as T | undefined,
      put: async (key: string, value: unknown) => void kv.set(key, value),
      delete: async (key: string) => kv.delete(key),
      setAlarm: async (at: number | Date) => void (alarm = Number(at)),
    } as unknown as Parameters<typeof openWithBackoff>[0],
  };
}

describe("openWithBackoff", () => {
  test("backs off from 5 minutes to an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 50].map((n) => openRetryMs(n) / 60_000)).toEqual([5, 10, 20, 40, 60, 60, 60]);
  });

  test("counts failures in a row, arms the next try, logs once, and clears on success", async () => {
    const s = fakeStorage();
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const fail = () => Promise.reject(new Error("migration failed"));
      for (let i = 1; i <= 3; i++) {
        await expect(openWithBackoff(s.storage, fail, () => 1000)).rejects.toThrow("migration failed");
        expect(s.kv.get(OPEN_FAILURES_KEY)).toBe(i);
        expect(s.alarm()).toBe(1000 + openRetryMs(i));
      }
      expect(log).toHaveBeenCalledTimes(1);
      expect(await openWithBackoff(s.storage, async () => "harness")).toBe("harness");
      expect(s.kv.has(OPEN_FAILURES_KEY)).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});
