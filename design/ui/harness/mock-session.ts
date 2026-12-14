// Stands in for packages/web/src/item/session.ts: a local Y.Doc with the fixture
// body, a local awareness with one remote editor (and a cursor), and a JSON
// socket with the fixture data and an agent in presence. No network.

import { applyDataOp, type Json, type Peer } from "@goop/shared";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { CapState } from "../../../packages/web/src/lib/cap";
import type { OpInput } from "../../../packages/web/src/lib/jsonws";
import { NOTE_BODY, NOTE_DATA, NOTE_ID, OTHER_BODY, SITE_BODY, SITE_DATA, SITE_ID } from "./fixtures";
import { rootFor } from "./mock-api";

export type BodyStatus = "connecting" | "connected" | "disconnected";

class FakeCap {
  state: CapState;
  constructor(id: string) {
    this.state = { root: rootFor(id), expiresAt: Date.now() + 3_600_000, role: "write" };
  }
  private listeners = new Set<(s: CapState) => void>();
  get root(): string {
    return this.state.root;
  }
  onChange(f: (s: CapState) => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }
  onGone(_f: () => void): () => void {
    return () => {};
  }
  emit(): void {
    for (const l of this.listeners) l(this.state);
  }
  refresh(): Promise<CapState> {
    return Promise.resolve(this.state);
  }
  ensure(): Promise<CapState> {
    return Promise.resolve(this.state);
  }
  close(): void {
    this.listeners.clear();
  }
}

/** The JsonSocket surface the pages use. */
export class FakeSocket {
  data: { data: Json | null; dataRev: number; tooLarge: boolean };
  peers: Peer[] = [
    { id: "p1", actor: "token:codex", role: "edit", state: { name: "codex", via: "mcp" } },
  ];
  status: "connecting" | "open" | "closed" = "open";
  private listeners = new Set<() => void>();

  constructor(data: Json) {
    this.data = { data, dataRev: 12, tooLarge: false };
  }
  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }
  setPresence(_s: Record<string, Json>): void {}
  async op(input: OpInput): Promise<number> {
    const op = input.op === "del" ? { op: "del" as const, path: input.path } : input;
    this.data = { ...this.data, data: applyDataOp(this.data.data ?? {}, op).root, dataRev: this.data.dataRev + 1 };
    for (const l of this.listeners) l();
    return this.data.dataRev;
  }
  close(): void {
    this.listeners.clear();
  }
}

/** Remote awareness entries never go stale (Awareness drops them after 30 s). */
const FOREVER = Number.MAX_SAFE_INTEGER;

export class ItemSession {
  readonly cap: FakeCap;
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  provider: { awareness: Awareness; on: (e: string, f: (a: never) => void) => void; off: () => void; destroy: () => void } | null = null;
  json: FakeSocket | null = null;
  gone = false;

  constructor(readonly id: string) {
    this.cap = new FakeCap(id);
    // A note made in the harness (New note, page=item-new) starts empty.
    if (!id.includes("C8new")) this.text.insert(0, id === NOTE_ID ? NOTE_BODY : id === SITE_ID ? SITE_BODY : OTHER_BODY);
  }

  onGone(_f: () => void): () => void {
    return () => {};
  }

  async start(): Promise<void> {
    const awareness = new Awareness(this.doc);
    awareness.setLocalStateField("user", { name: "Otter", color: 2 });
    // A remote editor, mid-sentence in "This week".
    const body = this.text.toString();
    const at = Math.max(0, body.indexOf(this.id === SITE_ID ? "Real visitor" : "the smoke test"));
    const pos = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(this.text, i));
    const remote = 424242;
    awareness.states.set(remote, { user: { name: "Heron", color: 1 }, cursor: { anchor: pos(at), head: pos(at + 9) } });
    awareness.meta.set(remote, { clock: 1, lastUpdated: FOREVER });
    // The editor mounts after this; tell its cursor plugin once it has.
    setTimeout(() => awareness.emit("change", [{ added: [remote], updated: [], removed: [] }, "remote"]), 50);

    this.provider = {
      awareness,
      on: (e, f) => {
        if (e === "sync") (f as (s: boolean) => void)(true);
        if (e === "status") (f as (s: { status: BodyStatus }) => void)({ status: "connected" });
      },
      off: () => {},
      destroy: () => awareness.destroy(),
    };
    this.json = new FakeSocket(this.id === SITE_ID ? SITE_DATA : NOTE_DATA);
    this.cap.emit();
  }

  destroy(): void {
    this.provider?.destroy();
    this.json?.close();
    this.cap.close();
    this.doc.destroy();
  }
}
