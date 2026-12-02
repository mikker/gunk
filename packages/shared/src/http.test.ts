import { expect, test } from "bun:test";
import { dataEtag, parseIfMatch, textEtag } from "./http";

test("etags", () => {
  expect(dataEtag(12)).toBe('"d12"');
  expect(textEtag(0)).toBe('"t0"');
});

test("parseIfMatch", () => {
  expect(parseIfMatch(null, "d")).toBeNull();
  expect(parseIfMatch("", "d")).toBeNull();
  expect(parseIfMatch('"d12"', "d")).toBe(12);
  expect(parseIfMatch(' "t3" ', "t")).toBe(3);
  for (const h of ['"t12"', 'W/"d12"', "*", '"d1", "d2"', "d12", '"d012"']) expect(parseIfMatch(h, "d")).toBe("invalid");
});
