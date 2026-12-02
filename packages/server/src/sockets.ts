// ItemDO's WebSockets (PLAN §3.1, §5.3): `_yjs` (y-websocket binary) and `_ws`
// (the JSON protocol), on the hibernation API. Everything a socket needs to
// survive hibernation lives in its attachment; presence and awareness caches
// are best-effort memory.
//
// D2: no await anywhere between receiving a frame and applying it.

import {
  CLOSE,
  parseClientMessage,
  utf8ByteLength,
  type Attribution,
  type ErrorCode,
  type HelloMessage,
  type ItemMeta,
  type Json,
  type Limits,
  type OpBroadcast,
  type Peer,
  type ProtocolErrorCode,
  type Role,
  type ServerMessage,
  type Subscription,
  type TextDelta,
} from "@toilet/shared";
import { accessForBasis, isGuest, type AccessBasis } from "./access";
import {
  composeDelta,
  decodeAwareness,
  decodeYMessage,
  encodeAwareness,
  encodeAwarenessFrame,
  encodeAwarenessRemoval,
  encodeStep1,
  encodeStep2,
  encodeUpdate,
  type AwarenessEntry,
} from "./body";
import type { Broadcaster, Item } from "./item";

export type SocketProtocol = "yjs" | "json";

/** Kept with serializeAttachment (max 2 KB), so it survives hibernation. */
export type SocketAttachment = {
  protocol: SocketProtocol;
  peerId: string;
  by: Attribution;
  basis: AccessBasis;
  role: Role;
  write: boolean;
  accessVersion: number;
  /** json only. */
  subscribe: Subscription[];
  /** yjs only: awareness client IDs this socket announced, with their last clocks. */
  awareness: { clientId: number; clock: number }[];
  /** json only: the last presence state, when small enough to keep here. */
  presence?: Record<string, Json>;
};

const ATTACHMENT_PRESENCE_BYTES = 1024;
const MAX_AWARENESS_IDS = 16;
const OPEN = 1;

export class SocketHub implements Broadcaster {
  /** Set by ItemDO right after construction (Item and the hub reference each other). */
  item!: Item;
  private readonly presence = new Map<string, Record<string, Json>>();
  private readonly awareness = new Map<number, AwarenessEntry>();
  private readonly rate = new Map<WebSocket, { second: number; count: number }>();
  private pendingText: { delta: TextDelta; actor: string } | null = null;
  private textTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly limits: Limits,
  ) {}

  // -------------------------------------------------------------------------
  // Accepting

  /** Accepts the server end of a new socket and greets it. The caller has checked access and the peer cap. */
  accept(server: WebSocket, att: SocketAttachment): void {
    // Deltas pending from before this socket joined are relative to an older text: send them first.
    if (att.protocol === "json") this.flushText();
    this.ctx.acceptWebSocket(server, [att.protocol]);
    server.serializeAttachment(att);
    if (att.protocol === "yjs") {
      const doc = this.item.doc();
      server.send(encodeStep1(doc));
      if (this.awareness.size > 0) server.send(encodeAwarenessFrame(encodeAwareness([...this.awareness.values()])));
      return;
    }
    const meta = this.item.meta()!;
    const subs = new Set(att.subscribe);
    const hello: HelloMessage = { type: "hello", role: att.role, dataRev: meta.dataRev, textRev: meta.textRev, data: null, text: null, peers: [] };
    if (subs.has("data")) {
      if (utf8ByteLength(this.item.data().json) > this.limits.helloInlineBytes) hello.tooLarge = { ...hello.tooLarge, data: true };
      else hello.data = this.item.data().root;
    }
    if (subs.has("text")) {
      const text = this.item.text();
      if (utf8ByteLength(text) > this.limits.helloInlineBytes) hello.tooLarge = { ...hello.tooLarge, text: true };
      else hello.text = text;
    }
    if (subs.has("presence")) hello.peers = this.peers();
    send(server, hello);
    this.broadcastPresence({ skip: server });
  }

  count(): number {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === OPEN).length;
  }

  // -------------------------------------------------------------------------
  // Messages

  message(ws: WebSocket, raw: string | ArrayBuffer): void {
    if (ws.readyState !== OPEN) return; // we closed it; frames already in flight are ignored
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) return;
    const meta = this.item.meta();
    if (!meta) return void ws.close(CLOSE.notFound, "not found");
    if (meta.deletingAt) return void ws.close(CLOSE.goingAway, "deleted");
    const size = typeof raw === "string" ? (raw.length * 3 > this.limits.wsMessageBytes ? utf8ByteLength(raw) : raw.length) : raw.byteLength;
    if (size > this.limits.wsMessageBytes) return this.drop(ws, att, CLOSE.tooLarge, "message too large");
    // Fencing normally rewrites attachments eagerly; re-check in case this socket was missed.
    if (att.accessVersion !== meta.accessVersion && !this.refence(ws, att, meta)) return;
    if (att.protocol === "yjs") this.yjsMessage(ws, att, raw);
    else this.jsonMessage(ws, att, raw);
  }

  private yjsMessage(ws: WebSocket, att: SocketAttachment, raw: string | ArrayBuffer): void {
    if (typeof raw === "string") return;
    const msg = decodeYMessage(new Uint8Array(raw));
    if (!msg) return;
    switch (msg.type) {
      case "step1":
        ws.send(encodeStep2(this.item.doc(), msg.stateVector));
        return;
      case "step2":
      case "update": {
        if (!att.write) return; // read-only sockets: dropped
        if (!this.allowWrite(ws, att)) return;
        if (msg.update.byteLength > this.limits.yjsUpdateBytes) return this.drop(ws, att, CLOSE.tooLarge, "update too large");
        const r = this.item.applyYUpdate(att.by, msg.update, ws);
        if (!r.ok) return this.drop(ws, att, CLOSE.tooLarge, r.error.message);
        return;
      }
      case "awareness": {
        const entries = decodeAwareness(msg.payload);
        if (!entries) return;
        let ids = att.awareness;
        for (const e of entries) {
          ids = ids.filter((x) => x.clientId !== e.clientId);
          if (e.state === "null") {
            this.awareness.delete(e.clientId);
          } else {
            ids.push({ clientId: e.clientId, clock: e.clock });
            this.awareness.set(e.clientId, e);
          }
        }
        att.awareness = ids.slice(-MAX_AWARENESS_IDS);
        ws.serializeAttachment(att);
        // Relayed to everyone, the sender included, so a lone client sees its own state.
        const frame = encodeAwarenessFrame(msg.payload);
        for (const peer of this.sockets("yjs")) peer.send(frame);
        return;
      }
      case "query_awareness":
        if (this.awareness.size > 0) ws.send(encodeAwarenessFrame(encodeAwareness([...this.awareness.values()])));
        return;
    }
  }

  private jsonMessage(ws: WebSocket, att: SocketAttachment, raw: string | ArrayBuffer): void {
    if (typeof raw !== "string") return send(ws, { type: "error", code: "bad_request", message: "expected a text frame" });
    const parsed = parseClientMessage(raw);
    if (!parsed.ok) return send(ws, { type: "error", ...(parsed.id ? { id: parsed.id } : {}), code: "bad_request", message: parsed.message });
    const msg = parsed.message;
    switch (msg.type) {
      case "op": {
        if (!att.write) return send(ws, { type: "error", id: msg.id, code: "read_only", message: "read-only" });
        if (!this.allowWrite(ws, att)) return;
        const op = msg.op === "del" ? { op: "del" as const, path: msg.path } : { op: msg.op, path: msg.path, value: msg.value };
        const r = this.item.writeData(att.by, msg.ifRev === undefined ? { op } : { op, ifRev: msg.ifRev });
        if (!r.ok) return send(ws, { type: "error", id: msg.id, code: protocolCode(r.error.code), message: r.error.message });
        return send(ws, { type: "ack", id: msg.id, ...r.value });
      }
      case "text_patch": {
        if (!att.write) return send(ws, { type: "error", id: msg.id, code: "read_only", message: "read-only" });
        if (!this.allowWrite(ws, att)) return;
        const r = this.item.patchText(att.by, msg.oldText, msg.newText);
        if (!r.ok) return send(ws, { type: "error", id: msg.id, code: protocolCode(r.error.code), message: r.error.message });
        return send(ws, { type: "ack", id: msg.id, textRev: r.value.textRev });
      }
      case "presence": {
        this.presence.set(att.peerId, msg.state);
        const small = utf8ByteLength(JSON.stringify(msg.state)) <= ATTACHMENT_PRESENCE_BYTES;
        if (small) att.presence = msg.state;
        else delete att.presence;
        ws.serializeAttachment(att);
        this.broadcastPresence();
        return;
      }
    }
  }

  /** Guest write rate limit (LIMITS.guestWritesPerSecond). Closes the socket when over. */
  private allowWrite(ws: WebSocket, att: SocketAttachment): boolean {
    if (!isGuest(att.basis)) return true;
    const second = Math.floor(Date.now() / 1000);
    const r = this.rate.get(ws);
    if (!r || r.second !== second) {
      this.rate.set(ws, { second, count: 1 });
      return true;
    }
    r.count += 1;
    if (r.count <= this.limits.guestWritesPerSecond) return true;
    this.drop(ws, att, CLOSE.rateLimited, "too many writes");
    return false;
  }

  // -------------------------------------------------------------------------
  // Closing

  /** The client closed (or errored). */
  closed(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    this.rate.delete(ws);
    if (att) this.cleanup(ws, att);
  }

  /** Server-side close, with the cleanup peers need now (not when the close handshake ends). */
  private drop(ws: WebSocket, att: SocketAttachment, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // already closing
    }
    this.rate.delete(ws);
    this.cleanup(ws, att);
  }

  private cleanup(ws: WebSocket, att: SocketAttachment): void {
    if (att.protocol === "yjs") {
      if (att.awareness.length === 0) return;
      for (const a of att.awareness) this.awareness.delete(a.clientId);
      const frame = encodeAwarenessRemoval(att.awareness);
      att.awareness = [];
      try {
        ws.serializeAttachment(att);
      } catch {
        // closed sockets may refuse; the removal is what matters
      }
      for (const peer of this.sockets("yjs", ws)) peer.send(frame);
    } else {
      this.presence.delete(att.peerId);
      this.broadcastPresence({ gone: ws });
    }
  }

  /** Closes every socket (deletion: 1001). */
  closeAll(code: number, reason: string): void {
    this.cancelText();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(code, reason);
      } catch {
        // already closing
      }
    }
    this.presence.clear();
    this.awareness.clear();
    this.rate.clear();
  }

  // -------------------------------------------------------------------------
  // Fencing (PLAN §3.1)

  /** After accessVersion changed: close sockets that lost access (4003), downgrade the rest in place. */
  fence(meta: ItemMeta): void {
    for (const ws of this.sockets(null)) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.accessVersion !== meta.accessVersion) this.refence(ws, att, meta);
    }
  }

  /** Re-resolves one socket's access. Returns false when it was closed. */
  private refence(ws: WebSocket, att: SocketAttachment, meta: ItemMeta): boolean {
    const access = accessForBasis(meta, att.basis);
    if (!access) {
      this.drop(ws, att, CLOSE.forbidden, "access revoked");
      return false;
    }
    const roleChanged = access.role !== att.role;
    att.role = access.role;
    att.write = access.write;
    att.accessVersion = access.accessVersion;
    ws.serializeAttachment(att);
    if (roleChanged && att.protocol === "json") this.broadcastPresence();
    return true;
  }

  // -------------------------------------------------------------------------
  // Broadcaster (called by Item inside the write's turn)

  yUpdate(update: Uint8Array, origin: unknown): void {
    const frame = encodeUpdate(update);
    for (const ws of this.sockets("yjs")) if (ws !== origin) ws.send(frame);
  }

  dataOp(msg: OpBroadcast): void {
    const s = JSON.stringify(msg);
    for (const ws of this.subscribers("data")) ws.send(s);
  }

  textDelta(delta: TextDelta, actor: string): void {
    if (this.pendingText && this.pendingText.actor !== actor) this.flushText();
    this.pendingText = { delta: composeDelta(this.pendingText?.delta ?? [], delta), actor };
    this.textTimer ??= setTimeout(() => this.flushText(), this.limits.textDeltaThrottleMs);
  }

  /** Sends the coalesced text delta now. */
  flushText(): void {
    if (this.textTimer) clearTimeout(this.textTimer);
    this.textTimer = null;
    const pending = this.pendingText;
    this.pendingText = null;
    if (!pending || pending.delta.length === 0) return;
    const meta = this.item.meta();
    if (!meta || meta.deletingAt) return;
    const s = JSON.stringify({ type: "text_delta", textRev: meta.textRev, delta: pending.delta, actor: pending.actor });
    for (const ws of this.subscribers("text")) ws.send(s);
  }

  private cancelText(): void {
    if (this.textTimer) clearTimeout(this.textTimer);
    this.textTimer = null;
    this.pendingText = null;
  }

  // -------------------------------------------------------------------------
  // Presence

  peers(except: WebSocket | null = null): Peer[] {
    return this.sockets("json", except).flatMap((ws) => {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att) return [];
      return [{ id: att.peerId, actor: att.by.actor, role: att.role, state: this.presence.get(att.peerId) ?? att.presence ?? {} }];
    });
  }

  /** `skip`: a socket that already has the list (it just got hello). `gone`: one that is leaving. */
  private broadcastPresence(opts: { skip?: WebSocket; gone?: WebSocket } = {}): void {
    const targets = this.subscribers("presence", opts.gone ?? null).filter((ws) => ws !== opts.skip);
    if (targets.length === 0) return;
    const s = JSON.stringify({ type: "presence", peers: this.peers(opts.gone ?? null) });
    for (const ws of targets) ws.send(s);
  }

  // -------------------------------------------------------------------------

  private sockets(tag: SocketProtocol | null, except: WebSocket | null = null): WebSocket[] {
    const all = tag ? this.ctx.getWebSockets(tag) : this.ctx.getWebSockets();
    return all.filter((ws) => ws !== except && ws.readyState === OPEN);
  }

  private subscribers(sub: Subscription, except: WebSocket | null = null): WebSocket[] {
    return this.sockets("json", except).filter((ws) => {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      return att?.subscribe.includes(sub) ?? false;
    });
  }
}

function send(ws: WebSocket, msg: ServerMessage): void {
  ws.send(JSON.stringify(msg));
}

function protocolCode(code: ErrorCode): ProtocolErrorCode {
  switch (code) {
    case "conflict":
    case "read_only":
    case "too_large":
    case "rate_limited":
      return code;
    default:
      return "bad_request";
  }
}
