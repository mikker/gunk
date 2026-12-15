import { expect, test } from "bun:test";
import { matches, rememberDocument, clearSearch, type DocumentHit } from "./documentSearch";

const doc = (title: string): DocumentHit => ({
  id: title, title, slug: null, tags: [], excerpt: "", hasIndexHtml: false, expiresAt: null,
});

test("ranks exact and prefix titles above partial, tag and excerpt matches", () => {
  const rows = [
    { ...doc("A"), tags: ["Pie"] }, { ...doc("B"), excerpt: "pie" },
    doc("Best pie"), doc("Pie recipe"), doc("Pie"), doc("ignored"),
  ];
  expect(matches(rows, " PIE ").map(r => r.id)).toEqual(["Pie", "Pie recipe", "Best pie", "A", "B"]);
});

test("recent IDs only rank live visible results, never reintroduce deleted or expired ones", () => {
  rememberDocument("C");
  rememberDocument("missing");
  const rows = [doc("A"), doc("B"), doc("C"), { ...doc("D"), expiresAt: new Date(0).toISOString() }];
  expect(matches(rows, "", "B").map(r => r.id)).toEqual(["C", "A"]);
  clearSearch();
  expect(matches(rows, "", undefined, 1)).toEqual([doc("A")]);
});
