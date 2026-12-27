// The agent's keys (PLAN-AGENT §1) over HTTP and in IndexDO: storing, sealing,
// resolving (the user's key wins), the org's switch, rotating AGENT_KEY_SECRET,
// and rows an older version left behind. The real Worker and IndexDO (`worker` project).

import { env, runInDurableObject } from "cloudflare:test";
import { type AgentKeyStatus, type AgentSettingsView, INDEX_DO_NAME } from "@gunk/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { Env } from "./env";
import type { IndexDO } from "./index-do";
import { keyring } from "./agent-secrets";
import { admin, body, browser, call, newUser, post } from "./testing/http";

const KEY = "sk-ant-api03-userkeyuserkeyuserkey-ABCD";
const ORG_KEY = "sk-ant-api03-orgkeyorgkeyorgkeyorg-WXYZ";
const SECRET = env.AGENT_KEY_SECRET as string;

const indexDo = () => env.INDEX.get(env.INDEX.idFromName(INDEX_DO_NAME)) as unknown as DurableObjectStub<IndexDO>;
const inIndex = <T>(fn: (index: IndexDO, state: DurableObjectState) => T | Promise<T>) => runInDurableObject(indexDo(), fn) as Promise<T>;

/** Swaps the IndexDO's AGENT_KEY_SECRET (as a redeploy would). */
const useSecret = (secret: string | undefined) =>
  inIndex((index) => {
    const self = index as unknown as { env: Env };
    self.env = { ...self.env, AGENT_KEY_SECRET: secret };
  });

const send = (method: string, path: string, json: unknown, headers: Record<string, string>) =>
  call(path, { method, headers: { ...browser, ...headers, "Content-Type": "application/json" }, body: JSON.stringify(json) });
const putKey = (json: unknown, headers: Record<string, string>) => send("PUT", "/api/agent/key", json, headers);
const putOrg = (json: unknown, headers: Record<string, string> = admin) => send("PUT", "/api/settings/agent", json, headers);
const patchOrg = (json: unknown, headers: Record<string, string> = admin) => send("PATCH", "/api/settings/agent", json, headers);
const status = async (headers: Record<string, string>) => body<AgentKeyStatus>(await call("/api/agent/key", { headers }));
const settings = async () => body<AgentSettingsView>(await call("/api/settings/agent", { headers: admin }));
const sqlIn = (query: string, ...args: unknown[]) => inIndex((_i, state) => state.storage.sql.exec(query, ...args).toArray());

afterEach(async () => {
  await useSecret(SECRET);
  await call("/api/settings/agent", { method: "DELETE", headers: admin });
  await patchOrg({ enabled: true });
});

describe("a user's own key", () => {
  it("sets, shows only its last four, replaces and removes", async () => {
    const u = await newUser();
    expect(await status(u.cookie)).toMatchObject({ set: false, last4: null, active: null, available: true, enabled: true, orgKeyShared: false });

    const set = await body<AgentKeyStatus>(await putKey({ apiKey: KEY, model: "claude-sonnet-4-6" }, u.cookie));
    expect(set).toMatchObject({ set: true, last4: "ABCD", baseUrl: null, model: "claude-sonnet-4-6", active: "user" });
    expect(set.updatedAt).toEqual(expect.any(String));
    expect(set.models.map((m) => m.id)).toContain("claude-sonnet-4-6");
    expect(set.defaultModel).toEqual(expect.any(String));

    // A new model without the key again keeps the key.
    expect(await body<AgentKeyStatus>(await putKey({ model: null }, u.cookie))).toMatchObject({ set: true, last4: "ABCD", model: null });
    // Anthropic's endpoint spelled out is the same as none.
    expect(await body<AgentKeyStatus>(await putKey({ apiKey: KEY, baseUrl: "https://api.anthropic.com/" }, u.cookie))).toMatchObject({ baseUrl: null, readable: true, endpointAllowed: true });

    expect(await body<AgentKeyStatus>(await call("/api/agent/key", { method: "DELETE", headers: u.cookie }))).toMatchObject({ set: false, last4: null, active: null });
    expect((await putKey({ model: "claude-sonnet-4-6" }, u.cookie)).status).toBe(400); // nothing to keep
  });

  it("refuses bad input", async () => {
    const u = await newUser();
    for (const bad of [
      { apiKey: "sk-proj-notanthropic-0123456789" },
      { apiKey: "sk-ant-short" },
      { apiKey: KEY, baseUrl: "http://proxy.example.com" },
      { apiKey: KEY, baseUrl: "http://127.0.0.1:9000" }, // loopback http is the org's only
      { apiKey: "proxy-key-0001", baseUrl: "https://proxy.example.com" }, // a member's key goes to Anthropic only
      { apiKey: "proxy-key-0001", baseUrl: "https://10.0.0.5" },
      { apiKey: "proxy-key-0001", baseUrl: "https://169.254.169.254" },
      { apiKey: KEY, model: "gpt-9" },
      { apiKey: 42 },
    ]) {
      const r = await putKey(bad, u.cookie);
      expect([JSON.stringify(bad), r.status]).toEqual([JSON.stringify(bad), 400]);
    }
    expect((await status(u.cookie)).set).toBe(false);
  });

  it("never sends or stores the key in plaintext", async () => {
    const u = await newUser();
    const responses = [await putKey({ apiKey: KEY }, u.cookie), await call("/api/agent/key", { headers: u.cookie })];
    await body(await putOrg({ apiKey: ORG_KEY }));
    responses.push(await call("/api/settings/agent", { headers: admin }), await patchOrg({ enabled: true }));
    for (const r of responses) {
      const text = await r.text();
      expect(text).not.toContain(KEY.slice(0, -4));
      expect(text).not.toContain(ORG_KEY.slice(0, -4));
    }
    const stored = await inIndex((_i, state) =>
      JSON.stringify([...state.storage.sql.exec("SELECT * FROM agent_keys").toArray(), ...state.storage.sql.exec("SELECT * FROM settings").toArray()]),
    );
    expect(stored).toContain("ABCD"); // last4
    expect(stored).not.toContain(KEY.slice(0, -4));
    expect(stored).not.toContain(ORG_KEY.slice(0, -4));
  });

  it("read-only tokens and team tokens can't set one", async () => {
    const u = await newUser();
    const { token } = await body<{ token: string }>(await post("/api/tokens", { name: "ro", scope: "ro" }, u.cookie), 201);
    const ro = { Authorization: `Bearer ${token}` };
    expect((await call("/api/agent/key", { headers: ro })).status).toBe(200);
    expect((await putKey({ apiKey: KEY }, ro)).status).toBe(403);
    expect((await call("/api/agent/key", { method: "DELETE", headers: ro })).status).toBe(403);
  });
});

describe("the org's key and settings", () => {
  it("admins only", async () => {
    const member = await newUser();
    for (const [method, json] of [["GET"], ["PUT", { apiKey: ORG_KEY }], ["PATCH", { enabled: false }], ["DELETE"]] as const) {
      const r = await call("/api/settings/agent", {
        method,
        headers: { ...member.cookie, "Content-Type": "application/json" },
        ...(json ? { body: JSON.stringify(json) } : {}),
      });
      expect([method, r.status]).toEqual([method, 403]);
    }
    // An admin with a session can.
    const adm = await newUser({ role: "admin" });
    expect((await call("/api/settings/agent", { headers: adm.cookie })).status).toBe(200);
  });

  it("sets, patches and removes", async () => {
    expect(await body<AgentSettingsView>(await call("/api/settings/agent", { headers: admin }))).toMatchObject({
      enabled: true,
      available: true,
      orgKey: { set: false, readable: true, endpointAllowed: true },
    });
    expect(await body<AgentSettingsView>(await putOrg({ apiKey: ORG_KEY, baseUrl: "http://127.0.0.1:9000", model: "claude-sonnet-4-6" }))).toMatchObject({
      orgKey: { set: true, last4: "WXYZ", baseUrl: "http://127.0.0.1:9000", model: "claude-sonnet-4-6" },
    });
    expect(await body<AgentSettingsView>(await patchOrg({ enabled: false }))).toMatchObject({ enabled: false });
    expect((await patchOrg({ enabled: "no" })).status).toBe(400);
    // Fields an older version took are ignored.
    expect(await body<AgentSettingsView>(await patchOrg({ orgKeyForAll: false, monthlyBudgetUsd: 1, baseUrlHosts: ["x.example.com"] }))).not.toHaveProperty("monthlyBudgetUsd");
    expect(await body<AgentSettingsView>(await call("/api/settings/agent", { method: "DELETE", headers: admin }))).toMatchObject({ orgKey: { set: false } });
  });
});

describe("where a user's key may go", () => {
  it("only to Anthropic's endpoint, checked again at every use", async () => {
    const u = await newUser();
    const uid = u.user.id;
    const keyOf = () => inIndex((index) => index.agentKey(uid));
    const r = await putKey({ apiKey: "proxy-key-0001", baseUrl: "https://proxy.example.com/v1" }, u.cookie);
    expect(await body(r, 400)).toMatchObject({ error: { details: { reason: "agent_endpoint_not_allowed" } } });

    // A key stored for another host (when an admin could allow one): stays stored, isn't used, and Settings says why.
    await body(await putKey({ apiKey: KEY }, u.cookie));
    await sqlIn("UPDATE agent_keys SET base_url = 'https://proxy.example.com/v1' WHERE user_id = ?", uid);
    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ set: true, endpointAllowed: false, active: null });
    // Changing only the model doesn't make it usable.
    const model = await putKey({ model: null, baseUrl: "https://proxy.example.com/v1" }, u.cookie);
    expect(await body(model, 400)).toMatchObject({ error: { details: { reason: "agent_endpoint_not_allowed" } } });
    // Without a usable key of their own, they run on the org's.
    await body(await putOrg({ apiKey: ORG_KEY }));
    expect((await keyOf())?.source).toBe("org");
  });

  it("the org's key keeps any endpoint", async () => {
    expect((await body<AgentSettingsView>(await putOrg({ apiKey: "org-proxy-key-1", baseUrl: "https://10.1.2.3/anthropic" }))).orgKey).toMatchObject({
      baseUrl: "https://10.1.2.3/anthropic",
      endpointAllowed: true,
      readable: true,
    });
  });
});

describe("which key the agent runs on", () => {
  it("the user's wins; else the org's, once set; none while the agent is off", async () => {
    const u = await newUser();
    const uid = u.user.id;
    const keyOf = () => inIndex((index) => index.agentKey(uid));

    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ active: null, orgKeyShared: false });
    // Setting the org's key is what shares it; a switch stored by an older version doesn't matter.
    await sqlIn("INSERT OR REPLACE INTO settings(key, value) VALUES ('agent.orgKeyForAll', 'false')");
    await body(await putOrg({ apiKey: ORG_KEY, model: "claude-sonnet-4-6" }));
    expect(await keyOf()).toEqual({ source: "org", provider: "anthropic", apiKey: ORG_KEY, baseUrl: null, model: "claude-sonnet-4-6" });
    expect(await status(u.cookie)).toMatchObject({ active: "org", orgKeyShared: true });

    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect(await keyOf()).toEqual({ source: "user", provider: "anthropic", apiKey: KEY, baseUrl: null, model: null });
    expect((await status(u.cookie)).active).toBe("user");

    // The org's key removed: only people with their own key.
    await call("/api/settings/agent", { method: "DELETE", headers: admin });
    expect((await keyOf())?.source).toBe("user");
    await call("/api/agent/key", { method: "DELETE", headers: u.cookie });
    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ active: null, orgKeyShared: false });

    // The agent off: no key, not even the user's own.
    await body(await putOrg({ apiKey: ORG_KEY }));
    await body(await patchOrg({ enabled: false }));
    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ set: true, active: null, enabled: false });

    // A disabled user: none.
    await body(await patchOrg({ enabled: true }));
    expect((await keyOf())?.source).toBe("user");
    await body(await send("PATCH", `/api/users/${uid}`, { status: "disabled" }, admin));
    expect(await keyOf()).toBeNull();
  });
});

describe("AGENT_KEY_SECRET", () => {
  it("rotates: keys sealed under the old secret stay readable and are re-sealed under the new one", async () => {
    const u = await newUser();
    await body(await putKey({ apiKey: KEY }, u.cookie));
    await body(await putOrg({ apiKey: ORG_KEY }));
    const kids = () =>
      inIndex((_i, state) => [
        state.storage.sql.exec<{ key_id: string }>("SELECT key_id FROM agent_keys WHERE user_id = ?", u.user.id).one().key_id,
        (JSON.parse(state.storage.sql.exec<{ value: string }>("SELECT value FROM settings WHERE key = 'agent.key'").one().value) as { sealed: { kid: string } }).sealed.kid,
      ]);
    const [oldUser, oldOrg] = await kids();

    await useSecret(`new-secret-0123456789abcdef, ${SECRET}`);
    expect((await inIndex((index) => index.agentKey(u.user.id)))?.apiKey).toBe(KEY);
    await call("/api/agent/key", { method: "DELETE", headers: u.cookie });
    expect((await inIndex((index) => index.agentKey(u.user.id)))?.apiKey).toBe(ORG_KEY);
    await body(await putKey({ apiKey: KEY }, u.cookie));
    const [newUserKid, newOrgKid] = await kids();
    expect(newUserKid).not.toBe(oldUser);
    expect(newOrgKid).not.toBe(oldOrg);
    expect(newUserKid).toBe(newOrgKid);

    // The old secret gone: both still read.
    await useSecret("new-secret-0123456789abcdef");
    expect((await inIndex((index) => index.agentKey(u.user.id)))?.apiKey).toBe(KEY);
    await call("/api/agent/key", { method: "DELETE", headers: u.cookie });
    expect((await inIndex((index) => index.agentKey(u.user.id)))?.apiKey).toBe(ORG_KEY);
  });

  it("a key sealed under a secret no longer set shows as unreadable until entered again", async () => {
    const u = await newUser();
    await body(await putKey({ apiKey: KEY }, u.cookie));
    await body(await putOrg({ apiKey: ORG_KEY }));

    // The old secret dropped: neither key can be read, and Settings says so.
    await useSecret("new-secret-0123456789abcdef");
    expect((await settings()).orgKey).toMatchObject({ set: true, last4: "WXYZ", readable: false });
    expect(await status(u.cookie)).toMatchObject({ set: true, last4: "ABCD", readable: false, active: null });
    // Entering it again fixes it.
    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect(await status(u.cookie)).toMatchObject({ readable: true, active: "user" });
  });

  it("binds a sealed key to its endpoint (v2), and re-seals v1 keys as v2 when read", async () => {
    const u = await newUser();
    const uid = u.user.id;
    await body(await putKey({ apiKey: KEY }, u.cookie));
    const row = async () => (await sqlIn("SELECT key_id, ciphertext, base_url FROM agent_keys WHERE user_id = ?", uid))[0] as { key_id: string; ciphertext: string };
    expect((await row()).key_id).toMatch(/^v2\./);

    // Someone with write access to the database points it elsewhere: it no longer decrypts.
    await sqlIn("UPDATE agent_keys SET base_url = 'https://api.anthropic.com/evil' WHERE user_id = ?", uid);
    expect(await inIndex((index) => index.agentKey(uid))).toBeNull();
    expect((await status(u.cookie)).readable).toBe(false);

    // A v1 seal (bound to the owner only), as the previous format stored it.
    const ring = (await keyring(SECRET))!;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`user:${uid}`) }, ring.byId.get(ring.current.id)!, new TextEncoder().encode(KEY));
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await sqlIn("UPDATE agent_keys SET key_id = ?, iv = ?, ciphertext = ?, base_url = NULL WHERE user_id = ?", `v1.${ring.current.id}`, b64(iv), b64(new Uint8Array(ct)), uid);
    expect((await inIndex((index) => index.agentKey(uid)))?.apiKey).toBe(KEY);
    expect((await row()).key_id).toBe(ring.current.kid);
    expect((await inIndex((index) => index.agentKey(uid)))?.apiKey).toBe(KEY);
  });

  it("without it, nothing is stored and the agent is off", async () => {
    const u = await newUser();
    await body(await putKey({ apiKey: KEY }, u.cookie));
    await useSecret(undefined);
    expect(await inIndex((index) => index.agentKey(u.user.id))).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ set: true, active: null, available: false });
    const r = await putKey({ apiKey: KEY }, u.cookie);
    expect(await body(r, 501)).toMatchObject({ error: { code: "not_implemented", details: { reason: "no_agent_key_secret" } } });
    expect((await putOrg({ apiKey: ORG_KEY })).status).toBe(501);
    expect((await body<AgentSettingsView>(await call("/api/settings/agent", { headers: admin }))).available).toBe(false);

    // A wrong secret: unreadable, so no key (not a wrong one).
    await useSecret("some-other-secret-0123456789");
    expect(await inIndex((index) => index.agentKey(u.user.id))).toBeNull();
  });
});
