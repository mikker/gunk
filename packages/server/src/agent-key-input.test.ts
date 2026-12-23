import { expect, test } from "bun:test";
import { cleanApiKey, cleanBaseUrl, cleanBudget, cleanKeyInput, cleanModel, last4, monthOf } from "./agent-key-input";

const user = { kind: "user", uid: "usr_1" } as const;
const org = { kind: "org" } as const;
const KEY = "sk-ant-api03-abcdefghijklmnop_QRST";

test("an Anthropic key for Anthropic's own endpoint; anything key-like for a proxy", () => {
  expect(cleanApiKey(KEY, null)).toEqual({ ok: true, value: KEY });
  expect(cleanApiKey(`  ${KEY}\n`, null)).toEqual({ ok: true, value: KEY });
  expect(cleanApiKey("sk-proj-abcdefghijklmnopqrstuv", null).ok).toBe(false);
  expect(cleanApiKey("sk-ant-short", null).ok).toBe(false);
  expect(cleanApiKey("sk-proxy-key", "https://proxy.example.com")).toEqual({ ok: true, value: "sk-proxy-key" });
  expect(cleanApiKey("has space inside", "https://proxy.example.com").ok).toBe(false);
  expect(cleanApiKey("short", "https://proxy.example.com").ok).toBe(false);
  expect(cleanApiKey("x".repeat(513), "https://proxy.example.com").ok).toBe(false);
  expect(cleanApiKey(42, null).ok).toBe(false);
  // Empty: keep the stored key.
  expect(cleanApiKey(undefined, null)).toEqual({ ok: true, value: null });
  expect(cleanApiKey("", null)).toEqual({ ok: true, value: null });
});

test("base URLs: https, or loopback http for the org's key only", () => {
  expect(cleanBaseUrl(undefined, user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("", user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("https://proxy.example.com/anthropic/", user)).toEqual({ ok: true, value: "https://proxy.example.com/anthropic" });
  expect(cleanBaseUrl("http://proxy.example.com", user).ok).toBe(false);
  expect(cleanBaseUrl("http://127.0.0.1:8080", user).ok).toBe(false);
  expect(cleanBaseUrl("http://127.0.0.1:8080", org)).toEqual({ ok: true, value: "http://127.0.0.1:8080" });
  expect(cleanBaseUrl("http://localhost:8080/", org)).toEqual({ ok: true, value: "http://localhost:8080" });
  expect(cleanBaseUrl("http://10.0.0.1", org).ok).toBe(false);
  expect(cleanBaseUrl("https://u:p@proxy.example.com", user).ok).toBe(false);
  expect(cleanBaseUrl("https://proxy.example.com/?k=1", user).ok).toBe(false);
  expect(cleanBaseUrl("ftp://proxy.example.com", org).ok).toBe(false);
  expect(cleanBaseUrl("not a url", user).ok).toBe(false);
});

test("models are IDs; empty is the default", () => {
  expect(cleanModel(null)).toEqual({ ok: true, value: null });
  expect(cleanModel("claude-sonnet-4-6")).toEqual({ ok: true, value: "claude-sonnet-4-6" });
  expect(cleanModel("claude sonnet").ok).toBe(false);
  expect(cleanModel("x".repeat(101)).ok).toBe(false);
});

test("a whole input: the key is checked against the endpoint it goes to", () => {
  expect(cleanKeyInput({ apiKey: KEY, model: "claude-sonnet-4-6" }, user)).toEqual({ ok: true, value: { apiKey: KEY, baseUrl: null, model: "claude-sonnet-4-6" } });
  expect(cleanKeyInput({ apiKey: "proxy-key-123", baseUrl: "https://p.example.com" }, user).ok).toBe(true);
  expect(cleanKeyInput({ apiKey: "proxy-key-123" }, user).ok).toBe(false);
});

test("budgets: null, or cents from 0.01", () => {
  expect(cleanBudget(null)).toEqual({ ok: true, value: null });
  expect(cleanBudget(10)).toEqual({ ok: true, value: 10 });
  expect(cleanBudget(12.345)).toEqual({ ok: true, value: 12.35 });
  for (const bad of [0, -1, 1e9, Number.NaN, "10", undefined]) expect(cleanBudget(bad).ok).toBe(false);
});

test("helpers", () => {
  expect(last4(KEY)).toBe("QRST");
  expect(monthOf(Date.UTC(2026, 0, 31, 23, 59))).toBe("2026-01");
});
