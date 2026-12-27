import { expect, test } from "bun:test";
import { cleanApiKey, cleanBaseUrl, cleanKeyInput, cleanModel, last4, userEndpointAllowed } from "./agent-key-input";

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

test("the org's key: any https endpoint, or loopback http", () => {
  expect(cleanBaseUrl(undefined, org)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("https://proxy.example.com/anthropic/", org)).toEqual({ ok: true, value: "https://proxy.example.com/anthropic" });
  expect(cleanBaseUrl("https://10.0.0.5", org)).toEqual({ ok: true, value: "https://10.0.0.5" });
  expect(cleanBaseUrl("http://127.0.0.1:8080", org)).toEqual({ ok: true, value: "http://127.0.0.1:8080" });
  expect(cleanBaseUrl("http://localhost:8080/", org)).toEqual({ ok: true, value: "http://localhost:8080" });
  expect(cleanBaseUrl("http://10.0.0.1", org).ok).toBe(false);
  expect(cleanBaseUrl("ftp://proxy.example.com", org).ok).toBe(false);
  expect(cleanBaseUrl("https://u:p@proxy.example.com", org).ok).toBe(false);
});

test("a user's key: Anthropic's endpoint only", () => {
  expect(cleanBaseUrl(undefined, user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("", user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("https://api.anthropic.com/", user)).toEqual({ ok: true, value: null });
  // Every other host is refused, with a reason the UI can tell.
  const refused = cleanBaseUrl("https://proxy.example.com/anthropic/", user);
  expect(refused).toMatchObject({ ok: false, error: { code: "bad_request", details: { reason: "agent_endpoint_not_allowed" } } });
  for (const bad of [
    "http://api.anthropic.com",
    "https://api.anthropic.com:8443",
    "https://api.anthropic.com/v1",
    "https://evil.api.anthropic.com",
    "http://127.0.0.1:8080",
    "https://127.0.0.1",
    "https://[::1]",
    "https://169.254.169.254/latest",
    "https://db.internal",
    "https://u:p@api.anthropic.com",
    "https://api.anthropic.com/?k=1",
    "not a url",
  ]) {
    expect([bad, cleanBaseUrl(bad, user).ok]).toEqual([bad, false]);
  }
});

test("a stored user key's endpoint is checked again at use", () => {
  expect(userEndpointAllowed(null)).toBe(true);
  expect(userEndpointAllowed("https://api.anthropic.com")).toBe(true);
  // Stored when an admin could allow other hosts: refused at use.
  expect(userEndpointAllowed("https://proxy.example.com")).toBe(false);
  expect(userEndpointAllowed("https://10.0.0.5")).toBe(false);
  expect(userEndpointAllowed("garbage")).toBe(false);
});

test("models are IDs; empty is the default", () => {
  expect(cleanModel(null)).toEqual({ ok: true, value: null });
  expect(cleanModel("claude-sonnet-4-6")).toEqual({ ok: true, value: "claude-sonnet-4-6" });
  expect(cleanModel("claude sonnet").ok).toBe(false);
  expect(cleanModel("x".repeat(101)).ok).toBe(false);
});

test("a whole input: the key is checked against the endpoint it goes to", () => {
  expect(cleanKeyInput({ apiKey: KEY, model: "claude-sonnet-4-6" }, user)).toEqual({ ok: true, value: { apiKey: KEY, baseUrl: null, model: "claude-sonnet-4-6" } });
  expect(cleanKeyInput({ apiKey: "proxy-key-123", baseUrl: "https://p.example.com" }, org).ok).toBe(true);
  expect(cleanKeyInput({ apiKey: "proxy-key-123", baseUrl: "https://p.example.com" }, user).ok).toBe(false);
  expect(cleanKeyInput({ apiKey: "proxy-key-123" }, user).ok).toBe(false);
});

test("helpers", () => {
  expect(last4(KEY)).toBe("QRST");
});
