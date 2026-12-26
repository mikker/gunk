import { describe, expect, test } from "bun:test";
import type { AgentEntry, AgentLiveState } from "@gunk/shared";
import { applyMessage, applyPage, type Conversation, EMPTY, IDLE, settlePending } from "./conversation";
import { opText, rows, smallDiff, undoOf } from "./rows";
import { sameJson } from "./undo";

const user = (id: number, text: string): AgentEntry => ({ id, kind: "pi.user", role: "user", content: text });
const call = (id: number, callId: string, name: string, args: Record<string, unknown>): AgentEntry =>
  ({ id, kind: "pi.assistant", role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }] }) as AgentEntry;
const said = (id: number, text: string): AgentEntry => ({ id, kind: "pi.assistant", role: "assistant", content: [{ type: "text", text }] });
const result = (id: number, callId: string, name: string, details?: unknown, isError = false): AgentEntry =>
  ({ id, kind: "pi.tool-result", role: "toolResult", toolName: name, toolCallId: callId, content: [{ type: "text", text: isError ? '{"error":{"code":"read_only","message":"view only"}}' : "{}" }], ...(details ? { details } : {}), ...(isError ? { isError } : {}) }) as AgentEntry;
const busy: AgentLiveState = { ...IDLE, busy: true };

describe("merging the live socket", () => {
  test("a view, updates, a streamed answer", () => {
    let c = applyMessage(EMPTY, { type: "view", item: "I", entries: [user(1, "hi")], before: null, live: IDLE, text: null });
    expect(c).toMatchObject({ loaded: true, earlier: null, entries: [{ id: 1 }] });
    c = applyMessage(c, { type: "update", item: "I", live: busy, text: "Hel" });
    c = applyMessage(c, { type: "update", item: "I", textAppend: "lo" });
    expect(c.text).toBe("Hello");
    c = applyMessage(c, { type: "update", item: "I", entries: [said(3, "Hello")], live: IDLE, text: null });
    expect(c.entries.map((e) => e.id)).toEqual([1, 3]);
    expect(c.text).toBeNull();
    // A repeated entry (a resumed watch) isn't doubled.
    c = applyMessage(c, { type: "view", item: "I", entries: [said(3, "Hello")], before: 1, live: IDLE, text: null });
    expect(c.entries.map((e) => e.id)).toEqual([1, 3]);
  });

  test("a window past what we have leaves a gap to load as earlier", () => {
    const c = applyMessage({ ...EMPTY, loaded: true, entries: [user(1, "a")] }, { type: "view", item: "I", entries: [user(90, "z")], before: 80, live: IDLE, text: null });
    expect(c.entries.map((e) => e.id)).toEqual([90]);
    expect(c.earlier).toBe(80);
    const page = applyPage(c, { itemId: "I", busy: false, entries: [user(70, "y"), user(80, "y2")], before: 60, runFailure: null });
    expect(page.entries.map((e) => e.id)).toEqual([70, 80, 90]);
    expect(page.earlier).toBe(60);
    // A first view that doesn't start the conversation: earlier from it.
    expect(applyMessage(EMPTY, { type: "view", item: "I", entries: [user(9, "q")], before: 5, live: IDLE, text: null }).earlier).toBe(5);
  });
});

describe("rows", () => {
  const undo = { kind: "text", oldText: "Gunk", newText: "world" } as const;
  const c: Conversation = {
    ...EMPTY,
    loaded: true,
    entries: [
      user(1, "Greet Gunk"),
      { id: 2, kind: "pi.system", role: "system", content: "" },
      call(3, "a", "read_item", {}),
      result(4, "a", "read_item"),
      call(5, "b", "edit_body", { oldText: "Hello world", newText: "Hello Gunk" }),
      result(6, "b", "edit_body", { itemId: "I", textRev: 2, undo }),
      call(7, "c", "update_data", { op: "set", path: "/title", value: "Hi" }),
      result(8, "c", "update_data", undefined, true),
      said(9, "Done."),
    ],
  };

  test("prompts, answers, and tool calls in words, with the diff and Undo of an edit", () => {
    const r = rows(c);
    expect(r.map((x) => (x.kind === "tool" ? `${x.kind}:${x.label}` : x.kind))).toEqual([
      "user",
      "tool:Read the document",
      "tool:Edited the body",
      "tool:Couldn't update data",
      "assistant",
    ]);
    const edit = r[2]!;
    expect(edit.kind === "tool" && edit.diff).toEqual({ before: "Hello ", removed: "world", added: "Gunk", after: "" });
    expect(undoOf(edit)).toEqual(undo);
    const failed = r[3]!;
    expect(failed.kind === "tool" && failed.error).toBe("view only");
    expect(undoOf(failed)).toBeNull();
  });

  test("a running tool, the streamed answer, queued and pending prompts, a failure", () => {
    const running: Conversation = { ...c, entries: [user(1, "x"), call(3, "a", "edit_body", { oldText: "a", newText: "b" })], live: { ...busy, tools: [{ callId: "a", name: "edit_body", status: "running" }], queued: [{ id: 5, text: "next" }] }, text: "Editing" };
    const r = rows(running, [{ key: "p1", text: "later", after: 3 }]);
    expect(r.map((x) => x.key)).toEqual(["e1", "ta", "streaming", "q5", "p1"]);
    expect(r[1]).toMatchObject({ status: "running", label: "Editing the body…" });
    const failed = rows({ ...c, live: { ...IDLE, runFailure: { reason: "agent_no_key", detail: "agent_no_key: …" } } });
    expect(failed.at(-1)).toMatchObject({ kind: "error", reason: "agent_no_key" });
    expect(rows({ ...c, live: { ...IDLE, runFailure: { reason: "aborted" } } }).at(-1)).toMatchObject({ text: "Stopped." });
  });

  test("a pending prompt goes once the conversation shows it", () => {
    const p = [{ key: "p1", text: "hi", after: 3 }, { key: "p2", text: "hi", after: 3 }];
    expect(settlePending(p, { ...EMPTY, entries: [user(1, "hi")] })).toBe(p); // older entry: not it
    expect(settlePending(p, { ...EMPTY, entries: [user(4, "hi")] })).toEqual([p[1]!]);
    expect(settlePending(p, { ...EMPTY, entries: [user(4, "hi")], live: { ...IDLE, queued: [{ id: 9, text: "hi" }] } })).toEqual([]);
  });
});

describe("file edits", () => {
  test("named by their file, with lines added and removed, and their Undo", () => {
    const fileUndo = { kind: "file", path: "app.js", etag: "e2", before: { text: "old" } } as const;
    const c: Conversation = {
      ...EMPTY,
      loaded: true,
      entries: [
        call(1, "a", "list_files", {}),
        result(2, "a", "list_files"),
        call(3, "b", "edit_file", { path: "app.js", oldText: "a", newText: "b" }),
        result(4, "b", "edit_file", { itemId: "I", file: { path: "app.js", added: 2, removed: 1 }, undo: fileUndo }),
        call(5, "c", "write_file", { path: "style.css", content: "x" }),
        result(6, "c", "write_file", { itemId: "I", file: { path: "style.css", added: 1, removed: 0, created: true } }),
        call(7, "d", "read_file", { path: "logo.png" }),
        result(8, "d", "read_file", undefined, true),
        call(9, "e", "ui_guide", {}),
      ],
      live: { ...busy, tools: [{ callId: "e", name: "ui_guide", status: "running" }] },
    };
    const r = rows(c);
    expect(r.map((x) => x.kind === "tool" && x.label)).toEqual(["Listed files", "Edited app.js", "Created style.css", "Couldn't read logo.png", "Reading the UI guide…"]);
    const edit = r[1]!;
    expect(edit.kind === "tool" && edit.file).toEqual({ path: "app.js", added: 2, removed: 1 });
    expect(undoOf(edit)).toEqual(fileUndo);
  });
});

describe("helpers", () => {
  test("smallDiff trims what's common and keeps a little context", () => {
    expect(smallDiff("abc", "abc")).toEqual({ before: "abc", removed: "", added: "", after: "" });
    expect(smallDiff("", "new")).toEqual({ before: "", removed: "", added: "new", after: "" });
    const long = `${"x ".repeat(50)}cat${" y".repeat(50)}`;
    const d = smallDiff(long, long.replace("cat", "dog"));
    expect(d).toEqual({ before: `…${"x ".repeat(20)}`, removed: "cat", added: "dog", after: `${" y".repeat(20)}…` });
    // Whole words.
    expect(smallDiff("We leave Friday.", "We leave Saturday.")).toEqual({ before: "We leave ", removed: "Friday.", added: "Saturday.", after: "" });
    expect(smallDiff("one two three", "one 2 three")).toEqual({ before: "one ", removed: "two", added: "2", after: " three" });
    expect(smallDiff("a 😀", "a 😃")).toEqual({ before: "a ", removed: "😀", added: "😃", after: "" });
  });

  test("opText says what a data op did", () => {
    expect(opText({ op: "set", path: "/title", value: "Shop" })).toBe('Set /title to "Shop"');
    expect(opText({ op: "del", path: "/done" })).toBe("Removed /done");
    expect(opText({ op: "push", path: "/todos", value: { text: "milk" } })).toBe('Added to /todos: {"text":"milk"}');
    expect(opText({ op: "merge", path: "", value: { a: 1 } })).toBe('Merged into the root: {"a":1}');
  });

  test("sameJson compares by value", () => {
    expect(sameJson({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameJson([1], { 0: 1 })).toBe(false);
    expect(sameJson(undefined, undefined)).toBe(true);
    expect(sameJson(null, undefined)).toBe(false);
  });
});
