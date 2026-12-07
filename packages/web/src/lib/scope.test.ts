import { expect, test } from "bun:test";
import { listQuery } from "./api";
import { scopeParams, scopeTeam, validScope } from "./scope";

test("scopeParams", () => {
  expect(scopeParams("visible")).toEqual({});
  expect(scopeParams("mine")).toEqual({ scope: "mine" });
  expect(scopeParams("all")).toEqual({ scope: "all" });
  expect(scopeParams("team:team_1")).toEqual({ team: "team_1" });
  expect(listQuery({ ...scopeParams("team:team_1"), q: "x" }).toString()).toBe("q=x&team=team_1&limit=50");
  expect(listQuery({ scope: "visible" }).toString()).toBe("limit=50");
});

test("scopeTeam", () => {
  expect(scopeTeam("team:team_1")).toBe("team_1");
  expect(scopeTeam("mine")).toBeNull();
});

test("validScope", () => {
  const opts = { teams: ["team_1"], admin: false };
  expect(validScope("team:team_1", opts)).toBe("team:team_1");
  expect(validScope("team:team_2", opts)).toBe("visible");
  expect(validScope("all", opts)).toBe("visible");
  expect(validScope("all", { ...opts, admin: true })).toBe("all");
  expect(validScope("junk", opts)).toBe("visible");
  expect(validScope("org", opts)).toBe("org");
});
