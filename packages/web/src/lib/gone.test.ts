import { expect, test } from "bun:test";
import { ApiError } from "./api";
import { isGoneClose, isGoneError } from "./gone";

test("isGoneError: 404 and 410 only", () => {
  expect(isGoneError(new ApiError(404, "not_found", ""))).toBe(true);
  expect(isGoneError(new ApiError(410, "gone", ""))).toBe(true);
  expect(isGoneError(new ApiError(401, "unauthorized", ""))).toBe(false);
  expect(isGoneError(new Error("x"))).toBe(false);
});

test("isGoneClose: 4004 only", () => {
  expect(isGoneClose(4004)).toBe(true);
  for (const c of [1000, 1001, 1006, 1012, 4003, null, undefined]) expect(isGoneClose(c)).toBe(false);
});
