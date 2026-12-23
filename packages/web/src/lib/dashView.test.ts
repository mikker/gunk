import { expect, test } from "bun:test";
import { parseView, readView } from "./dashView";

test("parseView: list, else grid", () => {
  expect(parseView("list")).toBe("list");
  expect(parseView("grid")).toBe("grid");
  expect(parseView(null)).toBe("grid");
  expect(parseView("table")).toBe("grid");
});

test("readView falls back to grid without storage", () => {
  expect(readView()).toBe("grid");
});
