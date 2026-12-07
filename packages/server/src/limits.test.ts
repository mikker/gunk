import { expect, spyOn, test } from "bun:test";
import { LIMITS } from "@gunk/shared";
import { envLimits, limitOverrides, maxJsonBodyBytes, parseByteSize } from "./limits";

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

test("parseByteSize: plain byte counts", () => {
  expect(parseByteSize(104857600)).toBe(104857600);
  expect(parseByteSize("104857600")).toBe(104857600);
  expect(parseByteSize(" 42 ")).toBe(42);
  expect(parseByteSize("42b")).toBe(42);
});

test("parseByteSize: binary units, any case, optional space", () => {
  expect(parseByteSize("500MB")).toBe(500 * MB);
  expect(parseByteSize("500 mb")).toBe(500 * MB);
  expect(parseByteSize("10GB")).toBe(10 * GB);
  expect(parseByteSize("10gib")).toBe(10 * GB);
  expect(parseByteSize("10G")).toBe(10 * GB);
  expect(parseByteSize("64KiB")).toBe(64 * KB);
  expect(parseByteSize("1TB")).toBe(1024 * GB);
  expect(parseByteSize("100MB")).toBe(LIMITS.fileBytes);
});

test("parseByteSize: fractions round down to whole bytes", () => {
  expect(parseByteSize("2.5GB")).toBe(2.5 * GB);
  expect(parseByteSize("0.5KB")).toBe(512);
  expect(parseByteSize(".5 MB")).toBe(MB / 2);
  expect(parseByteSize("1.0001KB")).toBe(1024);
});

test("parseByteSize: rejects anything else", () => {
  for (const bad of ["", " ", "0", "0MB", "-5", "-5MB", "1e9", "10 PB", "MB", "1.5.0", "10 GB extra", "0.0001B", "NaN", "Infinity"]) {
    expect(() => parseByteSize(bad)).toThrow(RangeError);
  }
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
    expect(() => parseByteSize(bad)).toThrow(RangeError);
  }
  expect(() => parseByteSize("99999999TB")).toThrow(/not a byte size/);
});

test("envLimits: overrides only the four storage limits", () => {
  const l = envLimits({ MAX_FILE_BYTES: "1GB", MAX_ITEM_BYTES: "10GB", MAX_DATA_BYTES: 4 * MB, MAX_BODY_BYTES: "8 MB" });
  expect(l.fileBytes).toBe(GB);
  expect(l.itemBytes).toBe(10 * GB);
  expect(l.dataBytes).toBe(4 * MB);
  expect(l.bodyBytes).toBe(8 * MB);
  expect(l.wsMessageBytes).toBe(LIMITS.wsMessageBytes);
  expect(envLimits({})).toEqual({ ...LIMITS });
});

test("envLimits: unset and empty keep the defaults; a fresh copy each call", () => {
  expect(limitOverrides({ MAX_FILE_BYTES: "", MAX_ITEM_BYTES: undefined })).toEqual({});
  const a = envLimits({});
  expect(a).not.toBe(envLimits({}));
  expect(a).not.toBe(LIMITS);
});

test("envLimits: an invalid value keeps the default and is logged once", () => {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const env = { MAX_FILE_BYTES: "lots", MAX_ITEM_BYTES: "2GB" };
    const l = envLimits(env);
    expect(l.fileBytes).toBe(LIMITS.fileBytes);
    expect(l.itemBytes).toBe(2 * GB);
    envLimits(env);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).toContain("MAX_FILE_BYTES");
  } finally {
    spy.mockRestore();
  }
});

test("maxJsonBodyBytes: body + data + 1 MB of envelope", () => {
  expect(maxJsonBodyBytes(LIMITS)).toBe(8 * MB);
  expect(maxJsonBodyBytes({ bodyBytes: 20 * MB, dataBytes: 4 * MB })).toBe(25 * MB);
});
