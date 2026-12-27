import { expect, test } from "bun:test";
import { b64urlEncode, utf8 } from "@gunk/shared";
import { type Binding, keyring, needsReseal, parseKid, parseSecrets, seal, unseal } from "./agent-secrets";

const A = "secret-a-0123456789abcdef";
const B = "secret-b-0123456789abcdef";
const U1: Binding = { owner: "user:usr_1", baseUrl: null };

test("seals and unseals, with a fresh IV every time", async () => {
  const ring = (await keyring(A))!;
  const one = await seal(ring, "sk-ant-hello", U1);
  const two = await seal(ring, "sk-ant-hello", U1);
  expect(one.iv).not.toBe(two.iv);
  expect(one.ct).not.toBe(two.ct);
  expect(one.ct).not.toContain("hello");
  expect(one.kid).toMatch(/^v2\.[A-Za-z0-9_-]{11}$/);
  expect(await unseal(ring, one, U1)).toBe("sk-ant-hello");
  expect(needsReseal(ring, one)).toBe(false);
});

test("a ciphertext is bound to its owner and endpoint, and can't be tampered with", async () => {
  const ring = (await keyring(A))!;
  const s = await seal(ring, "sk-ant-hello", U1);
  expect(await unseal(ring, s, { owner: "user:usr_2", baseUrl: null })).toBeNull();
  expect(await unseal(ring, s, { owner: "org", baseUrl: null })).toBeNull();
  // Pointed at another endpoint by a database write: unreadable.
  expect(await unseal(ring, s, { owner: "user:usr_1", baseUrl: "https://evil.example.com" })).toBeNull();
  const proxied = await seal(ring, "sk-ant-hello", { owner: "org", baseUrl: "https://proxy.example.com" });
  expect(await unseal(ring, proxied, { owner: "org", baseUrl: null })).toBeNull();
  expect(await unseal(ring, proxied, { owner: "org", baseUrl: "https://proxy.example.com" })).toBe("sk-ant-hello");
  const flipped = (s.ct[0] === "A" ? "B" : "A") + s.ct.slice(1);
  expect(await unseal(ring, { ...s, ct: flipped }, U1)).toBeNull();
  expect(await unseal(ring, { ...s, iv: "!!" }, U1)).toBeNull();
  expect(await unseal(ring, { ...s, kid: "v9.x" }, U1)).toBeNull();
});

test("v1 (bound to the owner only) still reads, and asks to be re-sealed", async () => {
  const ring = (await keyring(A))!;
  // A v1 seal, as the previous format wrote it: the same derived key, the owner alone as additional data.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8("org") }, ring.byId.get(ring.current.id)!, utf8("sk-ant-old"));
  const v1 = { kid: `v1.${ring.current.id}`, iv: b64urlEncode(iv), ct: b64urlEncode(new Uint8Array(ct)) };
  expect(await unseal(ring, v1, { owner: "org", baseUrl: "https://whatever.example.com" })).toBe("sk-ant-old");
  expect(await unseal(ring, v1, { owner: "user:usr_1", baseUrl: null })).toBeNull();
  expect(needsReseal(ring, v1)).toBe(true);
  expect(parseKid(v1.kid)).toEqual({ format: "v1", id: ring.current.id });
});

test("rotation: the first secret seals, any of them unseals", async () => {
  const org: Binding = { owner: "org", baseUrl: null };
  const old = (await keyring(A))!;
  const sealed = await seal(old, "sk-ant-old", org);
  const rotated = (await keyring(`${B}, ${A}`))!;
  expect(rotated.current.kid).not.toBe(sealed.kid);
  expect([...rotated.byId.keys()]).toEqual([rotated.current.id, old.current.id]);
  expect(needsReseal(rotated, sealed)).toBe(true);
  expect(await unseal(rotated, sealed, org)).toBe("sk-ant-old");
  const resealed = await seal(rotated, "sk-ant-old", org);
  expect(resealed.kid).toBe(rotated.current.kid);
  // Dropping the old secret makes what it sealed unreadable, not wrong.
  expect(await unseal((await keyring(B))!, sealed, org)).toBeNull();
  expect(await unseal((await keyring(B))!, resealed, org)).toBe("sk-ant-old");
});

test("the key ID is stable per secret and says nothing of it", async () => {
  expect((await keyring(A))!.current.kid).toBe((await keyring(A))!.current.kid);
  expect((await keyring(A))!.current.kid).not.toBe((await keyring(B))!.current.kid);
  expect((await keyring(A))!.current.kid).not.toContain("secret");
});

test("no secret, or a short one: no keyring", async () => {
  expect(await keyring(undefined)).toBeNull();
  expect(await keyring("")).toBeNull();
  expect(await keyring("short")).toBeNull();
  expect(await keyring(`${A},short`)).toBeNull();
  expect(parseSecrets(` ${A},\n${B} `)).toEqual([A, B]);
});
