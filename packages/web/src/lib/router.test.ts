import { expect, test } from "bun:test";
import { matchPath } from "./router";

test("matchPath", () => {
  expect(matchPath("/")).toEqual({ name: "dashboard" });
  expect(matchPath("")).toEqual({ name: "dashboard" });
  expect(matchPath("/login")).toEqual({ name: "login" });
  expect(matchPath("/items/01ABC")).toEqual({ name: "item", id: "01ABC" });
  expect(matchPath("/items/a%20b/")).toEqual({ name: "item", id: "a b" });
  expect(matchPath("/items/x/y")).toEqual({ name: "missing" });
  expect(matchPath("/nope")).toEqual({ name: "missing" });
});
