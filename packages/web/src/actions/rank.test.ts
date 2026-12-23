import { describe, expect, test } from "bun:test";
import { combine, parseQuery, score, STRONG } from "./rank";

describe("score", () => {
  test("exact, prefix, word start, all words, keyword, substring", () => {
    expect(score("Share", "share")).toBe(100);
    expect(score("New note", "new")).toBe(90);
    expect(score("Copy view link", "view")).toBe(70);
    expect(score("Copy view link", "copy link")).toBe(STRONG);
    expect(score("Delete", "remove", ["remove"])).toBeLessThan(STRONG);
    expect(score("Delete", "lete")).toBeGreaterThan(0);
    expect(score("Delete", "lete")).toBeLessThan(STRONG);
    expect(score("Delete", "pin")).toBe(0);
    expect(score("Delete", "  ")).toBe(0);
  });
});

describe("parseQuery", () => {
  test("> narrows to actions", () => {
    expect(parseQuery(">  pin ")).toEqual({ q: "pin", actionsOnly: true });
    expect(parseQuery(" >")).toEqual({ q: "", actionsOnly: true });
    expect(parseQuery(" pin ")).toEqual({ q: "pin", actionsOnly: false });
  });
});

describe("combine", () => {
  const docs = [{ title: "Share notes" }, { title: "Garden" }];
  const kinds = (q: string, actions: { item: string; score: number }[], d = docs) =>
    combine(actions, d, q).map((r) => (r.kind === "action" ? `a:${r.item}` : `d:${r.item.title}`));

  test("a strong action match comes before documents", () => {
    expect(kinds("share", [{ item: "Share", score: score("Share", "share") }])).toEqual(["a:Share", "d:Share notes", "d:Garden"]);
  });

  test("a weak action match comes after documents", () => {
    expect(kinds("are", [{ item: "Share", score: score("Share", "are") }])).toEqual(["d:Share notes", "d:Garden", "a:Share"]);
  });

  test("an exact document title beats an action's prefix match", () => {
    expect(kinds("new", [{ item: "New note", score: 90 }], [{ title: "New" }])).toEqual(["d:New", "a:New note"]);
  });

  test("drops actions that don't match and keeps search's document order", () => {
    expect(kinds("x", [{ item: "Pin", score: 0 }])).toEqual(["d:Share notes", "d:Garden"]);
  });
});
