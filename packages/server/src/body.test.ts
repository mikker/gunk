import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import type { TextDelta } from "@toilet/shared";
import {
  applyDelta,
  bodyText,
  checkBodyUpdate,
  composeDelta,
  decodeAwareness,
  decodeYMessage,
  encodeAwareness,
  encodeAwarenessFrame,
  encodeAwarenessRemoval,
  encodeStep1,
  encodeStep2,
  encodeUpdate,
  findAll,
  fromYDelta,
  normalizeDelta,
  replaceOnce,
  setText,
  textEdits,
} from "./body";

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}
const ALPHABET = ["a", "b", "c", " ", "\n", "é", "😀", "👍🏽"];
function randomText(r: () => number, max: number): string {
  let s = "";
  const n = Math.floor(r() * max);
  for (let i = 0; i < n; i++) s += ALPHABET[Math.floor(r() * ALPHABET.length)];
  return s;
}

describe("y-websocket framing", () => {
  test("a client and the server converge through step1/step2/update frames", () => {
    const server = new Y.Doc();
    bodyText(server).insert(0, "hello");
    const client = new Y.Doc();
    bodyText(client).insert(0, "world ");

    const s1 = decodeYMessage(encodeStep1(client));
    expect(s1?.type).toBe("step1");
    const reply = decodeYMessage(encodeStep2(server, (s1 as { stateVector: Uint8Array }).stateVector));
    expect(reply?.type).toBe("step2");
    Y.applyUpdate(client, (reply as { update: Uint8Array }).update);

    const up = decodeYMessage(encodeUpdate(Y.encodeStateAsUpdate(client)));
    expect(up?.type).toBe("update");
    Y.applyUpdate(server, (up as { update: Uint8Array }).update);
    expect(bodyText(server).toString()).toBe(bodyText(client).toString());
  });

  test("junk decodes to null", () => {
    expect(decodeYMessage(new Uint8Array([]))).toBeNull();
    expect(decodeYMessage(new Uint8Array([9]))).toBeNull();
    expect(decodeYMessage(new Uint8Array([0, 7, 0]))).toBeNull();
    expect(decodeYMessage(new Uint8Array([3]))).toEqual({ type: "query_awareness" });
  });

  test("awareness entries round-trip, and removal bumps the clock with a null state", () => {
    const entries = [
      { clientId: 7, clock: 3, state: '{"user":{"name":"A"}}' },
      { clientId: 123456789, clock: 0, state: "null" },
    ];
    const frame = encodeAwarenessFrame(encodeAwareness(entries));
    const msg = decodeYMessage(frame);
    expect(msg?.type).toBe("awareness");
    expect(decodeAwareness((msg as { payload: Uint8Array }).payload)).toEqual(entries);
    const removal = decodeYMessage(encodeAwarenessRemoval([{ clientId: 7, clock: 3 }]));
    expect(decodeAwareness((removal as { payload: Uint8Array }).payload)).toEqual([{ clientId: 7, clock: 4, state: "null" }]);
    expect(decodeAwareness(new Uint8Array([5]))).toBeNull();
  });
});

describe("text edits", () => {
  test("setText produces the target text, keeps surrogate pairs whole, and survives a Yjs round trip", () => {
    const r = rng(1);
    for (let i = 0; i < 300; i++) {
      const doc = new Y.Doc();
      const text = bodyText(doc);
      const a = randomText(r, 40);
      const b = randomText(r, 40);
      text.insert(0, a);
      setText(text, b);
      expect(text.toString()).toBe(b);
      const copy = new Y.Doc();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
      expect(bodyText(copy).toString()).toBe(b);
    }
  });

  test("edits are minimal for a small change", () => {
    expect(textEdits("hello world", "hello brave world")).toEqual([{ index: 6, delete: 0, insert: "brave " }]);
    expect(textEdits("same", "same")).toEqual([]);
  });

  test("a large, unrelated change falls back to one replace", () => {
    const a = "x" + "a".repeat(150_000) + "y";
    const b = "x" + "b".repeat(150_000) + "y";
    expect(textEdits(a, b)).toEqual([{ index: 1, delete: 150_000, insert: "b".repeat(150_000) }]);
  });

  test("setText reports no-ops", () => {
    const doc = new Y.Doc();
    bodyText(doc).insert(0, "x");
    expect(setText(bodyText(doc), "x")).toBe(false);
    expect(setText(bodyText(doc), "y")).toBe(true);
  });

  test("replaceOnce needs exactly one (possibly overlapping) match", () => {
    expect(replaceOnce("a b c", "b", "B")).toBe("a B c");
    expect(replaceOnce("a b b", "b", "B")).toBeNull();
    expect(replaceOnce("abc", "x", "y")).toBeNull();
    expect(replaceOnce("aaa", "aa", "b")).toBeNull();
    expect(findAll("aaaa", "aa", 10)).toEqual([0, 1, 2]);
  });
});

describe("deltas", () => {
  test("normalize merges and trims", () => {
    expect(normalizeDelta([{ retain: 1 }, { retain: 2 }, { insert: "a" }, { insert: "b" }, { delete: 0 }, { retain: 3 }])).toEqual([
      { retain: 3 },
      { insert: "ab" },
    ]);
  });

  test("compose(a, b) applies like a then b (fuzz)", () => {
    const r = rng(42);
    const randomDelta = (len: number): TextDelta => {
      const out: TextDelta = [];
      let pos = 0;
      while (pos < len || r() < 0.3) {
        const kind = r();
        if (kind < 0.33) out.push({ insert: randomText(r, 4) || "z" });
        else if (pos < len) {
          const n = 1 + Math.floor(r() * (len - pos));
          out.push(kind < 0.66 ? { retain: n } : { delete: n });
          pos += n;
        } else break;
        if (out.length > 8) break;
      }
      return out;
    };
    for (let i = 0; i < 2000; i++) {
      const s = "abcdefghij".slice(0, Math.floor(r() * 10));
      const a = randomDelta(s.length);
      const s1 = applyDelta(s, a);
      const b = randomDelta(s1.length);
      expect(applyDelta(s, composeDelta(a, b))).toBe(applyDelta(s1, b));
    }
  });

  test("Y.Text event deltas compose into the net change", () => {
    const doc = new Y.Doc();
    const text = bodyText(doc);
    text.insert(0, "hello world");
    const before = text.toString();
    let acc: TextDelta = [];
    text.observe((e) => {
      acc = composeDelta(acc, fromYDelta(e.delta as never));
    });
    text.insert(5, ",");
    text.delete(0, 1);
    text.insert(0, "J");
    text.insert(text.length, "!");
    expect(applyDelta(before, acc)).toBe(text.toString());
    expect(JSON.stringify(acc)).not.toContain("ello"); // never the full body
  });
});

describe("checkBodyUpdate", () => {
  const updateOf = (fn: (doc: Y.Doc) => void, base?: Y.Doc): Uint8Array => {
    const doc = new Y.Doc();
    if (base) Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
    const sv = Y.encodeStateVector(doc);
    fn(doc);
    return Y.encodeStateAsUpdate(doc, sv);
  };

  test("accepts plain text inserts and deletions in the body", () => {
    const base = new Y.Doc();
    bodyText(base).insert(0, "hello world");
    expect(checkBodyUpdate(Y.encodeStateAsUpdate(base))).toBeNull();
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).insert(5, ","), base))).toBeNull();
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).delete(0, 6), base))).toBeNull();
  });

  test("rejects embeds, formatting, nested types, other roots and garbage", () => {
    const base = new Y.Doc();
    bodyText(base).insert(0, "hello world");
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).insertEmbed(0, { img: 1 }), base))).not.toBeNull();
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).format(0, 5, { bold: true }), base))).not.toBeNull();
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).insert(0, "x", { bold: true }), base))).not.toBeNull();
    expect(checkBodyUpdate(updateOf((d) => d.getText("other").insert(0, "x")))).not.toBeNull();
    expect(checkBodyUpdate(updateOf((d) => d.getMap("body2").set("k", "v")))).not.toBeNull();
    expect(checkBodyUpdate(updateOf((d) => bodyText(d).applyDelta([{ insert: new Y.Map() }]), base))).not.toBeNull();
    expect(checkBodyUpdate(new Uint8Array([1, 2, 3, 250, 250]))).not.toBeNull();
  });
});
