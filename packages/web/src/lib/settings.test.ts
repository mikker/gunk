import { expect, test } from "bun:test";
import { parseList, pickSection, sections, slugify } from "./settings";

test("sections by who you are", () => {
  const ids = (m: Parameters<typeof sections>[0]) => sections(m).map((s) => s.id);
  expect(ids({ admin: true, legacy: true, teams: {} })).toEqual(["tokens"]);
  expect(ids({ admin: false, legacy: false, teams: {} })).toEqual(["profile", "tokens", "teams"]);
  expect(ids({ admin: false, legacy: false, teams: { t: "owner" } })).toEqual(["profile", "tokens", "teams", "invites"]);
  expect(ids({ admin: true, legacy: false, teams: {} })).toEqual(["profile", "tokens", "teams", "users", "invites", "org"]);
});

test("pickSection", () => {
  const all = sections({ admin: false, legacy: false, teams: {} });
  expect(pickSection(all, null)).toBe("profile");
  expect(pickSection(all, "teams")).toBe("teams");
  expect(pickSection(all, "org")).toBe("profile");
});

test("slugify", () => {
  expect(slugify("Design Team!")).toBe("design-team");
  expect(slugify("  Ærø & Co  ")).toBe("r-co");
  expect(slugify("Café")).toBe("cafe");
  expect(slugify("---")).toBe("");
});

test("parseList", () => {
  expect(parseList("Acme, example\nfoo  acme")).toEqual(["acme", "example", "foo"]);
  expect(parseList("  ")).toEqual([]);
});
