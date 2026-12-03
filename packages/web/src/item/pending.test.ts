import { expect, test } from "bun:test";
import * as Y from "yjs";
import { type ProviderLike, trackPending } from "./pending";

function fakeProvider(): ProviderLike & { emitSync: (s: boolean) => void } {
  const fs = new Set<(s: boolean) => void>();
  return {
    wsconnected: true,
    synced: true,
    ws: { bufferedAmount: 0 },
    on: (_e, f) => void fs.add(f),
    off: (_e, f) => void fs.delete(f),
    emitSync(s) {
      this.synced = s;
      for (const f of fs) f(s);
    },
  };
}

test("an edit while connected and synced is not pending", () => {
  const doc = new Y.Doc();
  const p = fakeProvider();
  const t = trackPending(doc, p);
  doc.getText("body").insert(0, "hi");
  expect(t.pending()).toBe(false);
});

test("an edit while offline is pending until the next sync", () => {
  const doc = new Y.Doc();
  const p = fakeProvider();
  const t = trackPending(doc, p);
  p.wsconnected = false;
  p.synced = false;
  doc.getText("body").insert(0, "hi");
  expect(t.pending()).toBe(true);
  p.wsconnected = true;
  p.emitSync(true);
  expect(t.pending()).toBe(false);
});

test("updates from the server don't count; buffered frames do", () => {
  const doc = new Y.Doc();
  const p = fakeProvider();
  const t = trackPending(doc, p);
  p.synced = false;
  const other = new Y.Doc();
  other.getText("body").insert(0, "remote");
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), p);
  expect(t.pending()).toBe(false);
  p.ws = { bufferedAmount: 12 };
  expect(t.pending()).toBe(true);
});

test("stop detaches", () => {
  const doc = new Y.Doc();
  const p = fakeProvider();
  const t = trackPending(doc, p);
  t.stop();
  p.synced = false;
  doc.getText("body").insert(0, "hi");
  expect(t.pending()).toBe(false);
});
