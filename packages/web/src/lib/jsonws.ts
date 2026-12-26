// A client for the JSON WebSocket at `<root>/_ws` (PLAN §5.3): keeps a live copy
// of `data` and the presence list, sends ops, and reconnects with backoff.
// The URL is asked for on every connect, so a refreshed capability is picked up.

import { applyDataOp, CLOSE, type Json, type Peer, type ServerMessage } from "@gunk/shared";

export type DataState = { data: Json | null; dataRev: number; tooLarge: boolean };
export type Status = "connecting" | "open" | "closed";

type Pending = { resolve: (rev: number | undefined) => void; reject: (e: Error) => void };

export type OpInput =
  | { op: "set" | "merge" | "push"; path: string; value: Json }
  | { op: "del"; path: string };

export class JsonSocket {
  data: DataState = { data: null, dataRev: 0, tooLarge: false };
  peers: Peer[] = [];
  status: Status = "connecting";
  private ws: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private seq = 0;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private presence: Record<string, Json> = {};
  private listeners = new Set<() => void>();
  private frameListeners = new Set<(msg: ServerMessage) => void>();

  constructor(
    private readonly url: () => Promise<string>,
    /**
     * Called after a failed (re)connect, so the owner can mint a fresh capability;
     * with code 4004 the item is gone, and the socket has stopped.
     */
    private readonly onFailure: (attempts: number, code: number | null) => void = () => {},
  ) {
    void this.connect();
  }

  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  /** Every frame from the server, as it arrives (for what this class doesn't keep itself). */
  onFrame(f: (msg: ServerMessage) => void): () => void {
    this.frameListeners.add(f);
    return () => void this.frameListeners.delete(f);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  setPresence(state: Record<string, Json>): void {
    this.presence = state;
    this.send({ type: "presence", state });
  }

  /**
   * Sends an op; resolves with the new dataRev once committed, rejects on an
   * error frame. A `set` at the root replaces everything, so the server wants
   * the revision it was based on: it is sent as `ifRev`.
   */
  op(input: OpInput): Promise<number | undefined> {
    const id = `w${++this.seq}`;
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("Not connected. Try again in a moment."));
        return;
      }
      this.pending.set(id, { resolve, reject });
      const ifRev = input.op === "set" && input.path === "" ? { ifRev: this.data.dataRev } : {};
      this.send({ type: "op", id, ...input, ...ifRev });
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close(1000);
    this.listeners.clear();
    this.frameListeners.clear();
  }

  private send(msg: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    this.status = "connecting";
    this.emit();
    let url: string;
    try {
      url = await this.url();
    } catch {
      this.retry();
      return;
    }
    if (this.closed) return;
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.attempts = 0;
      this.status = "open";
      if (Object.keys(this.presence).length) this.send({ type: "presence", state: this.presence });
      this.emit();
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      try {
        this.handle(JSON.parse(e.data) as ServerMessage);
      } catch {
        // ignore a malformed frame
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.status = "closed";
      for (const p of this.pending.values()) p.reject(new Error("Connection lost. Try again."));
      this.pending.clear();
      this.emit();
      if (this.closed) return;
      if (e.code === CLOSE.notFound) {
        // The item is gone: stop, and tell the owner.
        this.closed = true;
        this.onFailure(this.attempts + 1, e.code);
        return;
      }
      if (e.code === CLOSE.forbidden) {
        // Expired capability or a share change: get a fresh one, then reconnect at once.
        this.onFailure(this.attempts + 1, e.code);
        this.attempts = 0;
      } else if (!opened) this.onFailure(this.attempts + 1, null);
      this.retry();
    };
  }

  private retry(): void {
    if (this.closed) return;
    this.attempts++;
    const delay = Math.min(250 * 2 ** this.attempts, 10_000);
    this.timer = setTimeout(() => void this.connect(), delay);
  }

  private handle(msg: ServerMessage): void {
    for (const f of this.frameListeners) f(msg);
    switch (msg.type) {
      case "hello":
        this.data = { data: msg.data, dataRev: msg.dataRev, tooLarge: msg.tooLarge?.data === true };
        this.peers = msg.peers;
        break;
      case "op": {
        if (msg.dataRev <= this.data.dataRev) return;
        const root = this.data.data ?? {};
        try {
          const op = msg.op === "del" ? { op: "del" as const, path: msg.path } : { op: msg.op, path: msg.path, value: msg.value };
          this.data = { ...this.data, data: applyDataOp(root, op).root, dataRev: msg.dataRev };
        } catch {
          // Out of step: take it from the top on the next connect.
          this.ws?.close(4000, "resync");
        }
        break;
      }
      case "ack": {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        p?.resolve(msg.dataRev);
        return;
      }
      case "error": {
        if (msg.id) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          p?.reject(new Error(msg.message));
        }
        return;
      }
      case "presence":
        this.peers = msg.peers;
        break;
      case "text_delta":
      case "comment":
        return;
    }
    this.emit();
  }
}
