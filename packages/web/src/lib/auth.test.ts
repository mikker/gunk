import { expect, test } from "bun:test";
import { githubUrl, inviteCode, loginError, passwordProblem } from "./auth";

test("githubUrl", () => {
  expect(githubUrl({ returnTo: "/_/items/x" })).toBe("/api/auth/github?return=%2F_%2Fitems%2Fx");
  expect(githubUrl({ returnTo: "/_/settings", mode: "link" })).toBe("/api/auth/github?return=%2F_%2Fsettings&mode=link");
  expect(githubUrl({ returnTo: "/_/", invite: "inv_a.b" })).toBe("/api/auth/github?return=%2F_%2F&invite=inv_a.b");
});

test("loginError", () => {
  expect(loginError(null)).toBeNull();
  expect(loginError("not_invited")).toContain("invite");
  expect(loginError("disabled")).toContain("disabled");
  expect(loginError("whatever")).toContain("Try again");
});

test("inviteCode", () => {
  expect(inviteCode("#inv_abc.def")).toBe("inv_abc.def");
  expect(inviteCode("")).toBeNull();
  expect(inviteCode("#")).toBeNull();
  // A malformed escape is kept as it is, not thrown.
  expect(inviteCode("#inv_abc.%E0%A4%A")).toBe("inv_abc.%E0%A4%A");
});

test("passwordProblem", () => {
  expect(passwordProblem("short")).toContain("At least");
  expect(passwordProblem("long enough pw")).toBeNull();
});
