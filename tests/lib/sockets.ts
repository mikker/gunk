// WebSocket clients for the protocol tests: the JSON `_ws` protocol, and a
// minimal y-websocket client for `_yjs` built from yjs + y-protocols.

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { RawWebSocket } from "./rawws";

type Msg = { type: string; [k: string]: any }; // any: protocol frames are probed field by field

/** Resolves when the socket is open; rejects if it closes first. */
function opened(ws: RawWebSocket, ms = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      ws.close();
      reject(new Error(`socket didn't open in ${ms} ms`));
    }, ms);
    ws.addEventListener("open", () => clearTimeout(t), { once: true });
    ws.addEventListener("close", () => clearTimeout(t), { once: true });
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("close", (e: any) => reject(new Error(`closed before open: ${e.code} ${e.reason}`)), { once: true });
    ws.addEventListener("error", () => reject(new Error("socket error before open")), { once: true });
  });
}

export class JsonSocket {
  readonly messages: Msg[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private waiters = new Set<() => void>();
  private seq = 0;

  private constructor(readonly ws: RawWebSocket) {
    ws.addEventListener("message", (e: any) => {
      this.messages.push(JSON.parse(String(e.data)) as Msg);
      for (const w of this.waiters) w();
    });
    this.closed = new Promise((resolve) => ws.addEventListener("close", (e: any) => resolve({ code: e.code, reason: e.reason }), { once: true }));
  }

  static async open(url: string): Promise<JsonSocket> {
    const s = new JsonSocket(new RawWebSocket(url));
    await opened(s.ws);
    return s;
  }

  send(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  /** Sends an op or text_patch with a fresh id, and waits for its ack or error. */
  async request(msg: Record<string, unknown>): Promise<Msg> {
    const id = `r${++this.seq}`;
    this.send({ ...msg, id });
    return this.next((m) => (m.type === "ack" || m.type === "error") && m.id === id);
  }

  /** The first message (already received or future) matching `pred`. */
  next(pred: (m: Msg) => boolean, ms = 5000): Promise<Msg> {
    const found = this.messages.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const check = () => {
        const m = this.messages.find(pred);
        if (m) {
          this.waiters.delete(check);
          clearTimeout(t);
          resolve(m);
        }
      };
      const t = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`no matching message in ${ms} ms; got ${JSON.stringify(this.messages.map((m) => m.type))}`));
      }, ms);
      this.waiters.add(check);
    });
  }

  close(): void {
    this.ws.close();
  }
}

/** Waits for a socket to close, with a timeout. */
export function closedWithin(s: { closed: Promise<{ code: number }> }, ms = 5000): Promise<{ code: number }> {
  return Promise.race([s.closed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`still open after ${ms} ms`)), ms))]);
}

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

/** A y-websocket client for `<root>/_yjs`: syncs `getText("body")` and relays awareness. */
export class YjsClient {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  readonly awareness = new awarenessProtocol.Awareness(this.doc);
  readonly closed: Promise<{ code: number; reason: string }>;
  synced = false;

  private constructor(readonly ws: RawWebSocket) {
    ws.addEventListener("message", (e: any) => this.receive(new Uint8Array(e.data as ArrayBuffer)));
    this.closed = new Promise((resolve) => ws.addEventListener("close", (e: any) => resolve({ code: e.code, reason: e.reason }), { once: true }));
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.sendRaw(encoding.toUint8Array(enc));
    });
    this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === this) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed]));
      this.sendRaw(encoding.toUint8Array(enc));
    });
  }

  static async open(url: string): Promise<YjsClient> {
    const c = new YjsClient(new RawWebSocket(url));
    await opened(c.ws);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, c.doc);
    c.sendRaw(encoding.toUint8Array(enc));
    return c;
  }

  private sendRaw(bytes: Uint8Array): void {
    if (this.ws.readyState === RawWebSocket.OPEN) this.ws.send(bytes);
  }

  private receive(bytes: Uint8Array): void {
    const dec = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const kind = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
      if (kind === syncProtocol.messageYjsSyncStep2) this.synced = true;
      if (encoding.length(enc) > 1) this.sendRaw(encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), this);
    }
  }

  close(): void {
    this.awareness.destroy();
    this.ws.close();
  }
}
