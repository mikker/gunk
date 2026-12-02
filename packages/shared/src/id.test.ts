import { describe, expect, test } from "bun:test";
import { ID_LENGTH, idTimestamp, isValidSlug, looksLikeId, mintId, ulid, verifyId } from "./id";
import { importSigningKey } from "./signing";

const key = await importSigningKey("test-key");
const other = await importSigningKey("other-key");

describe("ulid", () => {
  test("encodes time in the first 10 chars", () => {
    const u = ulid(1_700_000_000_000);
    expect(u).toHaveLength(26);
    expect(u.slice(0, 10)).toBe("01HF7YAT00");
  });
  test("is random after the time", () => {
    expect(ulid(0).slice(10)).not.toBe(ulid(0).slice(10));
  });
});

describe("mintId / verifyId", () => {
  test("mints 32 URL-safe chars that verify", async () => {
    const id = await mintId(key);
    expect(id).toHaveLength(ID_LENGTH);
    expect(id).toMatch(/^[0-9A-Z]{26}[A-Za-z0-9_-]{6}$/);
    expect(looksLikeId(id)).toBe(true);
    expect(await verifyId(key, id)).toBe(true);
  });
  test("rejects another key's tag, a tampered ULID and garbage", async () => {
    const id = await mintId(key);
    expect(await verifyId(other, id)).toBe(false);
    const flipped = (id[20] === "A" ? "B" : "A");
    expect(await verifyId(key, id.slice(0, 20) + flipped + id.slice(21))).toBe(false);
    expect(await verifyId(key, id.slice(0, 26) + "AAAAAA")).toBe(false);
    expect(await verifyId(key, "not-an-id")).toBe(false);
    expect(await verifyId(key, id + "x")).toBe(false);
  });
  test("idTimestamp reads the ULID time", async () => {
    expect(idTimestamp(await mintId(key, 1_700_000_000_123))).toBe(1_700_000_000_123);
  });
});

describe("slugs", () => {
  test("accepts simple slugs", () => {
    for (const s of ["a", "my-notes", "2026-plan", "x".repeat(64)]) expect(isValidSlug(s)).toBe(true);
  });
  test("rejects bad slugs", () => {
    for (const s of ["", "-a", "a-", "A", "a_b", "a b", "x".repeat(65), "é"]) expect(isValidSlug(s)).toBe(false);
  });
  test("rejects anything shaped like an ID", () => {
    const idShaped = "0".repeat(26) + "abcdef";
    expect(looksLikeId(idShaped)).toBe(true);
    expect(isValidSlug(idShaped)).toBe(false);
  });
});
