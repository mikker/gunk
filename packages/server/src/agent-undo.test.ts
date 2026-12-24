import { describe, expect, test } from "bun:test";
import { applyDataOp, applyTextUndo, type Json } from "@gunk/shared";
import { bodyEditUndo, bodyUndo, dataUndo, MAX_UNDO_VALUE_BYTES } from "./agent-undo";

const patch = (text: string, oldText: string, newText: string) => {
  const at = text.indexOf(oldText);
  if (at === -1 || text.indexOf(oldText, at + 1) !== -1) return null;
  return text.slice(0, at) + newText + text.slice(at + oldText.length);
};

describe("bodyUndo", () => {
  test("reverses a replacement, with eight characters of context (fewer at the body's ends)", () => {
    const u = bodyUndo("Hello world", "world", "Gunk")!;
    expect(u).toEqual({ kind: "text", oldText: "Hello Gunk", newText: "Hello world", atStart: true, atEnd: true });
    expect(applyTextUndo("Hello Gunk", u)).toBe("Hello world");
    // Typing next to it, near it, or a second copy: no longer the edit.
    expect(applyTextUndo("Hello Gunks", u)).toBeNull();
    expect(applyTextUndo("Hello Gunk Gunk", u)).toBeNull();
    expect(applyTextUndo("Oh. Hello Gunk", u)).toBeNull(); // the context reached the start
    const long = "It was the final word of the night";
    const mid = bodyUndo(long, "final", "draft")!;
    expect(mid).toEqual({ kind: "text", oldText: "was the draft word of", newText: "was the final word of" });
    expect(applyTextUndo("It was the draft word of the night", mid)).toBe(long);
    expect(applyTextUndo("It was the draftly word of the night", mid)).toBeNull();
    expect(applyTextUndo("It was teh draft word of the night", mid)).toBeNull();
    // A one-character edit next to common text still carries enough to be found only where it was.
    const one = bodyUndo("a b a b a b c", "c", "d")!;
    expect(one.oldText.length).toBeGreaterThanOrEqual(9);
    expect(bodyUndo("x", "x", "y")).toEqual({ kind: "text", oldText: "y", newText: "x", atStart: true, atEnd: true });
    expect(applyTextUndo("yz", bodyUndo("x", "x", "y")!)).toBeNull();
  });

  test("adds context until the new span is unique", () => {
    const before = "a cat. a dog.";
    const u = bodyUndo(before, "dog", "cat")!;
    const after = patch(before, "dog", "cat")!;
    expect(u.oldText.length).toBeGreaterThan(3);
    expect(patch(after, u.oldText, u.newText)).toBe(before);
  });

  test("anchors a deletion on its surroundings", () => {
    const before = "one two three";
    const u = bodyUndo(before, " two", "")!;
    expect(patch("one three", u.oldText, u.newText)).toBe(before);
  });

  test("gives up on an edit it can't place", () => {
    expect(bodyUndo("x x", "x", "y")).toBeNull();
    expect(bodyUndo("abc", "zzz", "y")).toBeNull();
    // The whole body replaced by nothing: no span to find.
    expect(bodyUndo("all", "all", "")).toBeNull();
  });

  test("round-trips random edits", () => {
    const words = ["a", "b", "ab", " ", "\n", "ba"];
    for (let i = 0; i < 500; i++) {
      const text = Array.from({ length: 12 }, (_, j) => words[(i * 7 + j * 13 + ((i * j) % 5)) % words.length]).join("");
      const from = (i * 3) % text.length;
      const oldText = text.slice(from, from + 1 + (i % 4));
      const newText = words[i % words.length]!.repeat(i % 3);
      const u = bodyUndo(text, oldText, newText);
      if (!u) continue;
      const after = patch(text, oldText, newText)!;
      expect(applyTextUndo(after, u)).toBe(text);
    }
  });
});

describe("bodyEditUndo", () => {
  test("only when the write came right after the read", () => {
    const before = { body: "Hello world", textRev: 4 };
    expect(bodyEditUndo(before, 5, "world", "Gunk")).toEqual(bodyUndo("Hello world", "world", "Gunk"));
    // Someone typed between: what was read isn't what the edit replaced.
    expect(bodyEditUndo(before, 6, "world", "Gunk")).toBeNull();
    expect(bodyEditUndo(null, 5, "world", "Gunk")).toBeNull();
  });
});

describe("dataUndo", () => {
  const data: Json = { todos: [{ text: "milk" }], title: "Shop" };
  test("set, merge, push and del keep the value before and after", () => {
    expect(dataUndo(data, { op: "set", path: "/title", value: "List" })).toEqual({ kind: "data", path: "/title", before: { value: "Shop" }, after: { value: "List" } });
    expect(dataUndo(data, { op: "set", path: "/new", value: 1 })).toEqual({ kind: "data", path: "/new", after: { value: 1 } });
    expect(dataUndo(data, { op: "del", path: "/title" })).toEqual({ kind: "data", path: "/title", before: { value: "Shop" } });
    expect(dataUndo(data, { op: "push", path: "/todos", value: { text: "eggs" } })).toEqual({
      kind: "data",
      path: "/todos",
      before: { value: [{ text: "milk" }] },
      after: { value: [{ text: "milk" }, { text: "eggs" }] },
    });
    expect(dataUndo(data, { op: "merge", path: "", value: { title: null, done: true } })!.after).toEqual({ value: { todos: [{ text: "milk" }], done: true } });
  });

  test("leaves the input alone", () => {
    const copy = structuredClone(data);
    dataUndo(data, { op: "push", path: "/todos", value: 1 });
    expect(data).toEqual(copy);
    expect(applyDataOp(structuredClone(data), { op: "del", path: "/title" }).root).toEqual({ todos: [{ text: "milk" }] });
  });

  test("gives up on a failing op or a big value", () => {
    expect(dataUndo(data, { op: "push", path: "/title", value: 1 })).toBeNull();
    expect(dataUndo({}, { op: "set", path: "/big", value: "x".repeat(MAX_UNDO_VALUE_BYTES + 1) })).toBeNull();
  });
});
