import { expect, test } from "bun:test";
import {
  cleanApiKey,
  cleanBaseUrl,
  cleanBaseUrlHosts,
  cleanBudget,
  cleanKeyInput,
  cleanModel,
  last4,
  monthOf,
  privateHostProblem,
  userEndpointAllowed,
} from "./agent-key-input";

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

test("a user's key: Anthropic's endpoint, or an allowed public host", () => {
  expect(cleanBaseUrl(undefined, user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("", user)).toEqual({ ok: true, value: null });
  expect(cleanBaseUrl("https://api.anthropic.com/", user)).toEqual({ ok: true, value: null });
  // Nothing allowed: every other host is refused, with a reason the UI can tell.
  const refused = cleanBaseUrl("https://proxy.example.com/anthropic/", user);
  expect(refused).toMatchObject({ ok: false, error: { code: "bad_request", details: { reason: "agent_endpoint_not_allowed" } } });
  const hosts = ["proxy.example.com", "llm.example.org:8443"];
  expect(cleanBaseUrl("https://proxy.example.com/anthropic/", user, hosts)).toEqual({ ok: true, value: "https://proxy.example.com/anthropic" });
  expect(cleanBaseUrl("https://PROXY.example.com:443", user, hosts)).toEqual({ ok: true, value: "https://proxy.example.com" });
  expect(cleanBaseUrl("https://llm.example.org:8443/v1", user, hosts).ok).toBe(true);
  // The port is part of what's allowed; so is https.
  expect(cleanBaseUrl("https://proxy.example.com:8443", user, hosts).ok).toBe(false);
  expect(cleanBaseUrl("https://llm.example.org", user, hosts).ok).toBe(false);
  expect(cleanBaseUrl("http://proxy.example.com", user, hosts).ok).toBe(false);
  expect(cleanBaseUrl("https://evil.proxy.example.com", user, hosts).ok).toBe(false);
  for (const bad of [
    "http://127.0.0.1:8080",
    "https://127.0.0.1",
    "https://2130706433", // 127.0.0.1, in another spelling
    "https://0x7f.1",
    "https://[::1]",
    "https://169.254.169.254/latest",
    "https://metadata",
    "https://db.internal",
    "https://printer.local",
    "https://nas.lan",
    "https://x.localhost",
  ]) {
    expect([bad, cleanBaseUrl(bad, user, [...hosts, "metadata", "db.internal"]).ok]).toEqual([bad, false]);
  }
  expect(cleanBaseUrl("https://u:p@proxy.example.com", user, hosts).ok).toBe(false);
  expect(cleanBaseUrl("https://proxy.example.com/?k=1", user, hosts).ok).toBe(false);
  expect(cleanBaseUrl("not a url", user).ok).toBe(false);
});

test("a stored user key's endpoint is checked again at use", () => {
  expect(userEndpointAllowed(null, [])).toBe(true);
  expect(userEndpointAllowed("https://api.anthropic.com", [])).toBe(true);
  expect(userEndpointAllowed("https://proxy.example.com", ["proxy.example.com"])).toBe(true);
  expect(userEndpointAllowed("https://proxy.example.com", [])).toBe(false);
  // Stored before this check existed: refused at use.
  expect(userEndpointAllowed("https://10.0.0.5", ["10.0.0.5"])).toBe(false);
  expect(userEndpointAllowed("http://proxy.example.com", ["proxy.example.com"])).toBe(false);
  expect(userEndpointAllowed("garbage", ["proxy.example.com"])).toBe(false);
});

test("allowed hosts: public DNS names only", () => {
  expect(cleanBaseUrlHosts([" Proxy.Example.com ", "https://llm.example.org:8443/", "proxy.example.com", "", "x.example.com:443"])).toEqual({
    ok: true,
    value: ["proxy.example.com", "llm.example.org:8443", "x.example.com"],
  });
  expect(cleanBaseUrlHosts([])).toEqual({ ok: true, value: [] });
  for (const bad of [["10.0.0.1"], ["[::1]"], ["localhost"], ["metadata"], ["db.internal"], ["a.local"], ["x.lan"], ["proxy.example.com/path"], ["u@proxy.example.com"], ["a b"], [1], "proxy.example.com", Array(21).fill("a.example.com")]) {
    expect([JSON.stringify(bad).slice(0, 40), cleanBaseUrlHosts(bad).ok]).toEqual([JSON.stringify(bad).slice(0, 40), false]);
  }
  expect(privateHostProblem("example.com")).toBeNull();
  expect(privateHostProblem("xn--bcher-kva.example")).toBeNull();
  expect(privateHostProblem("router.home.arpa")).toBe("a private name");
  expect(privateHostProblem("example.com.")).not.toBeNull();
});

test("models are IDs; empty is the default", () => {
  expect(cleanModel(null)).toEqual({ ok: true, value: null });
  expect(cleanModel("claude-sonnet-4-6")).toEqual({ ok: true, value: "claude-sonnet-4-6" });
  expect(cleanModel("claude sonnet").ok).toBe(false);
  expect(cleanModel("x".repeat(101)).ok).toBe(false);
});

test("a whole input: the key is checked against the endpoint it goes to", () => {
  expect(cleanKeyInput({ apiKey: KEY, model: "claude-sonnet-4-6" }, user)).toEqual({ ok: true, value: { apiKey: KEY, baseUrl: null, model: "claude-sonnet-4-6" } });
  expect(cleanKeyInput({ apiKey: "proxy-key-123", baseUrl: "https://p.example.com" }, user, ["p.example.com"]).ok).toBe(true);
  expect(cleanKeyInput({ apiKey: "proxy-key-123", baseUrl: "https://p.example.com" }, user).ok).toBe(false);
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
