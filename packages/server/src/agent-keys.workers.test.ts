// The agent's keys (PLAN-AGENT §1) over HTTP and in IndexDO: storing, sealing,
// resolving (the user's key wins), the org's switches, the monthly budget, and
// rotating AGENT_KEY_SECRET. The real Worker and IndexDO (`worker` project).

import { env, runInDurableObject } from "cloudflare:test";
import { type AgentKeyStatus, type AgentSettingsView, INDEX_DO_NAME } from "@gunk/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { Env } from "./env";
import type { IndexDO } from "./index-do";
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

afterEach(async () => {
  await useSecret(SECRET);
  await call("/api/settings/agent", { method: "DELETE", headers: admin });
  await patchOrg({ enabled: true, orgKeyForAll: true, monthlyBudgetUsd: null });
});

describe("a user's own key", () => {
  it("sets, shows only its last four, replaces and removes", async () => {
    const u = await newUser();
    expect(await status(u.cookie)).toMatchObject({ set: false, last4: null, active: null, available: true, enabled: true, orgKeyShared: false, budget: null });

    const set = await body<AgentKeyStatus>(await putKey({ apiKey: KEY, model: "claude-sonnet-4-6" }, u.cookie));
    expect(set).toMatchObject({ set: true, last4: "ABCD", baseUrl: null, model: "claude-sonnet-4-6", active: "user" });
    expect(set.updatedAt).toEqual(expect.any(String));
    expect(set.models.map((m) => m.id)).toContain("claude-sonnet-4-6");
    expect(set.defaultModel).toEqual(expect.any(String));

    // A new model without the key again keeps the key.
    expect(await body<AgentKeyStatus>(await putKey({ model: null }, u.cookie))).toMatchObject({ set: true, last4: "ABCD", model: null });
    // A new endpoint needs the key again.
    expect((await putKey({ baseUrl: "https://proxy.example.com" }, u.cookie)).status).toBe(400);
    const proxied = await body<AgentKeyStatus>(await putKey({ apiKey: "proxy-key-0001", baseUrl: "https://proxy.example.com/" }, u.cookie));
    expect(proxied).toMatchObject({ last4: "0001", baseUrl: "https://proxy.example.com" });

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
      orgKeyForAll: true,
      monthlyBudgetUsd: null,
      available: true,
      orgKey: { set: false },
    });
    expect(await body<AgentSettingsView>(await putOrg({ apiKey: ORG_KEY, baseUrl: "http://127.0.0.1:9000", model: "claude-sonnet-4-6" }))).toMatchObject({
      orgKey: { set: true, last4: "WXYZ", baseUrl: "http://127.0.0.1:9000", model: "claude-sonnet-4-6" },
    });
    expect(await body<AgentSettingsView>(await patchOrg({ enabled: false, orgKeyForAll: false, monthlyBudgetUsd: 12.345 }))).toMatchObject({
      enabled: false,
      orgKeyForAll: false,
      monthlyBudgetUsd: 12.35,
    });
    for (const bad of [{ enabled: "no" }, { monthlyBudgetUsd: 0 }, { monthlyBudgetUsd: "5" }]) expect((await patchOrg(bad)).status).toBe(400);
    expect(await body<AgentSettingsView>(await call("/api/settings/agent", { method: "DELETE", headers: admin }))).toMatchObject({ orgKey: { set: false } });
  });
});

describe("which key the agent runs on", () => {
  it("the user's wins; else the org's while shared; none while the agent is off", async () => {
    const u = await newUser();
    const uid = u.user.id;
    const keyOf = () => inIndex((index) => index.agentKey(uid));

    expect(await keyOf()).toBeNull();
    await body(await putOrg({ apiKey: ORG_KEY, model: "claude-sonnet-4-6" }));
    expect(await keyOf()).toEqual({ source: "org", provider: "anthropic", apiKey: ORG_KEY, baseUrl: null, model: "claude-sonnet-4-6" });
    expect(await status(u.cookie)).toMatchObject({ active: "org", orgKeyShared: true });

    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect(await keyOf()).toEqual({ source: "user", provider: "anthropic", apiKey: KEY, baseUrl: null, model: null });
    expect((await status(u.cookie)).active).toBe("user");

    // orgKeyForAll off: only people with their own key.
    await body(await patchOrg({ orgKeyForAll: false }));
    expect((await keyOf())?.source).toBe("user");
    await call("/api/agent/key", { method: "DELETE", headers: u.cookie });
    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ active: null, orgKeyShared: false });

    // The agent off: no key, not even the user's own.
    await body(await patchOrg({ orgKeyForAll: true, enabled: false }));
    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect(await keyOf()).toBeNull();
    expect(await status(u.cookie)).toMatchObject({ set: true, active: null, enabled: false });

    // A disabled user: none.
    await body(await patchOrg({ enabled: true }));
    expect((await keyOf())?.source).toBe("user");
    await body(await send("PATCH", `/api/users/${uid}`, { status: "disabled" }, admin));
    expect(await keyOf()).toBeNull();
  });

  it("caps each user's monthly spend on the org key, not on their own", async () => {
    const u = await newUser();
    const uid = u.user.id;
    const metered = (total: number) => inIndex((index) => index.meteredAgentKey(uid, total));
    await body(await putOrg({ apiKey: ORG_KEY }));
    await body(await patchOrg({ monthlyBudgetUsd: 1 }));

    expect((await metered(0)).key?.source).toBe("org"); // request 1 runs on the org key…
    expect((await metered(0.6)).key?.source).toBe("org"); // …and cost 0.60
    const over = await metered(1.1); // request 2 cost 0.50: 1.10 of 1.00
    expect(over.key).toBeNull();
    expect(over.overBudget).toMatchObject({ limitUsd: 1, spentUsd: expect.closeTo(1.1, 5) });
    expect(await inIndex((index) => index.agentKey(uid))).toBeNull();
    expect((await status(u.cookie)).budget).toMatchObject({ limitUsd: 1, spentUsd: expect.closeTo(1.1, 5) });
    expect((await status(u.cookie)).active).toBeNull();

    // Their own key isn't capped, and what it spends isn't charged to the org.
    await body(await putKey({ apiKey: KEY }, u.cookie));
    expect((await metered(1.1)).key?.source).toBe("user");
    expect((await metered(50)).key?.source).toBe("user");
    expect((await status(u.cookie)).budget?.spentUsd).toBeCloseTo(1.1, 5);

    // A higher cap lets them back on the org key.
    await call("/api/agent/key", { method: "DELETE", headers: u.cookie });
    await body(await patchOrg({ monthlyBudgetUsd: 2 }));
    expect((await metered(50)).key?.source).toBe("org");
    await body(await patchOrg({ monthlyBudgetUsd: null }));
    expect((await metered(100)).key?.source).toBe("org");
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
