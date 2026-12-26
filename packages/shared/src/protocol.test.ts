import { describe, expect, test } from "bun:test";
import { parseClientMessage, parseSubscribe } from "./protocol";

describe("parseClientMessage", () => {
  test("ops", () => {
    expect(parseClientMessage('{"type":"op","id":"c1","op":"set","path":"/todos/t1","value":{"x":1},"ifRev":12}')).toEqual({
      ok: true,
      message: { type: "op", id: "c1", op: "set", path: "/todos/t1", value: { x: 1 }, ifRev: 12 },
    });
    expect(parseClientMessage('{"type":"op","id":"c2","op":"del","path":"/a","value":1}')).toEqual({
      ok: true,
      message: { type: "op", id: "c2", op: "del", path: "/a" },
    });
    expect(parseClientMessage('{"type":"op","id":"c3","op":"merge","path":"","value":null}').ok).toBe(true);
  });
  test("bad ops carry the id back", () => {
    expect(parseClientMessage('{"type":"op","id":"c1","op":"nuke","path":"/a"}')).toMatchObject({ ok: false, id: "c1" });
    expect(parseClientMessage('{"type":"op","id":"c1","op":"set","path":"a","value":1}')).toMatchObject({ ok: false, id: "c1" });
    expect(parseClientMessage('{"type":"op","id":"c1","op":"set","path":"/a"}')).toMatchObject({ ok: false, id: "c1" });
    expect(parseClientMessage('{"type":"op","id":"c1","op":"set","path":"/a","value":1,"ifRev":-1}')).toMatchObject({ ok: false });
    expect(parseClientMessage('{"type":"op","op":"set","path":"/a","value":1}')).toMatchObject({ ok: false });
  });
  test("text_patch and presence", () => {
    expect(parseClientMessage('{"type":"text_patch","id":"c2","oldText":"a","newText":"b"}')).toEqual({
      ok: true,
      message: { type: "text_patch", id: "c2", oldText: "a", newText: "b" },
    });
    expect(parseClientMessage('{"type":"text_patch","id":"c2","oldText":"","newText":"b"}').ok).toBe(false);
    expect(parseClientMessage('{"type":"presence","state":{"name":"Mikkel"}}')).toEqual({
      ok: true,
      message: { type: "presence", state: { name: "Mikkel" } },
    });
    expect(parseClientMessage('{"type":"presence","state":[1]}').ok).toBe(false);
  });
  test("junk", () => {
    for (const raw of ["", "nope", "[]", "null", '{"type":"hello"}']) expect(parseClientMessage(raw).ok).toBe(false);
  });
});

test("parseSubscribe", () => {
  expect(parseSubscribe(null)).toEqual(["data", "text", "presence"]);
  expect(parseSubscribe("text,data")).toEqual(["data", "text"]);
  expect(parseSubscribe("presence,bogus")).toEqual(["presence"]);
  expect(parseSubscribe("")).toEqual([]);
  expect(parseSubscribe("comments,data")).toEqual(["data", "comments"]);
});
