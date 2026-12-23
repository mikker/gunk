import { expect, test } from "bun:test";
import { keyring, parseSecrets, seal, unseal } from "./agent-secrets";

const A = "secret-a-0123456789abcdef";
const B = "secret-b-0123456789abcdef";

test("seals and unseals, with a fresh IV every time", async () => {
  const ring = (await keyring(A))!;
  const one = await seal(ring, "sk-ant-hello", "user:usr_1");
  const two = await seal(ring, "sk-ant-hello", "user:usr_1");
  expect(one.iv).not.toBe(two.iv);
  expect(one.ct).not.toBe(two.ct);
  expect(one.ct).not.toContain("hello");
  expect(one.kid).toMatch(/^v1\.[A-Za-z0-9_-]{11}$/);
  expect(await unseal(ring, one, "user:usr_1")).toBe("sk-ant-hello");
});

test("a ciphertext is bound to its owner and can't be tampered with", async () => {
  const ring = (await keyring(A))!;
  const s = await seal(ring, "sk-ant-hello", "user:usr_1");
  expect(await unseal(ring, s, "user:usr_2")).toBeNull();
  expect(await unseal(ring, s, "org")).toBeNull();
  const flipped = (s.ct[0] === "A" ? "B" : "A") + s.ct.slice(1);
  expect(await unseal(ring, { ...s, ct: flipped }, "user:usr_1")).toBeNull();
  expect(await unseal(ring, { ...s, iv: "!!" }, "user:usr_1")).toBeNull();
});

test("rotation: the first secret seals, any of them unseals", async () => {
  const old = (await keyring(A))!;
  const sealed = await seal(old, "sk-ant-old", "org");
  const rotated = (await keyring(`${B}, ${A}`))!;
  expect(rotated.current.kid).not.toBe(sealed.kid);
  expect(await unseal(rotated, sealed, "org")).toBe("sk-ant-old");
  const resealed = await seal(rotated, "sk-ant-old", "org");
  expect(resealed.kid).toBe(rotated.current.kid);
  // Dropping the old secret makes what it sealed unreadable, not wrong.
  expect(await unseal((await keyring(B))!, sealed, "org")).toBeNull();
  expect(await unseal((await keyring(B))!, resealed, "org")).toBe("sk-ant-old");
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
