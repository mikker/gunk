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
  /** Owner-capability sockets: when the capability expires (ms since epoch). */
  capExpiresAt?: number;
};

const ATTACHMENT_PRESENCE_BYTES = 1024;
/** Awareness client IDs one socket may announce (a y-websocket client has one). */
const MAX_AWARENESS_IDS = 16;
/** One presence state, or one awareness entry's state, at most. */
export const PRESENCE_STATE_BYTES = 4 * 1024;
/** Presence and awareness frames per socket per second; more are dropped. Cursors move per keystroke. */
export const PRESENCE_PER_SECOND = 20;
/** Unsupported data (RFC 6455): an update that isn't plain text in the body. */
export const CLOSE_UNSUPPORTED = 1003;
const OPEN = 1;

/**
 * App-range stand-ins for the protocol close codes we send, for a runtime that
 * refuses those. celld (0.6.3) applies the browser rule to server sockets
 * (only 1000 or 3000-4999) and throws for 1001, 1003 and 1009, where workerd
 * takes them. 4004 means "gone" to every client, as 1001 does.
 */
const APP_CLOSE_CODE: Record<number, number> = {
  [CLOSE.goingAway]: CLOSE.notFound,
  [CLOSE_UNSUPPORTED]: 4000,
  [CLOSE.tooLarge]: 4009,
};

/**
 * ws.close(code, reason). If the runtime refuses a protocol code (1000-2999),
 * closes with `fallback` instead (default: the code's app-range stand-in, or 1000).
 */
export function closeSocket(ws: WebSocket, code: number, reason: string, fallback?: number): void {
  try {
    ws.close(code, reason);
    return;
  } catch {
    if (code === 1000 || code >= 3000) return; // already closing
  }
  try {
    ws.close(fallback ?? APP_CLOSE_CODE[code] ?? 1000, reason);
  } catch {
    // already closing
  }
}

/** Guests may hold at most this many of the item's socket slots, leaving the rest for the owner. */
export function guestPeerLimit(limits: Limits): number {
  return Math.floor((limits.peersPerItem * 3) / 4);
}

export class SocketHub implements Broadcaster {
  /** Set by ItemDO right after construction (Item and the hub reference each other). */
  item!: Item;
  private readonly presence = new Map<string, Record<string, Json>>();
  private readonly awareness = new Map<number, AwarenessEntry>();
  private readonly rate = new Map<WebSocket, { second: number; writes: number; chatter: number }>();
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

  /** Open sockets; only link guests' with `guests`. */
  count(guests = false): number {
    const open = this.sockets(null);
    if (!guests) return open.length;
    return open.filter((ws) => {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      return att !== null && isGuest(att.basis);
    }).length;
  }

  // -------------------------------------------------------------------------
  // Messages

  message(ws: WebSocket, raw: string | ArrayBuffer): void {
    if (ws.readyState !== OPEN) return; // we closed it; frames already in flight are ignored
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att) return;
    const meta = this.item.meta();
    if (!meta) return closeSocket(ws, CLOSE.notFound, "not found");
    if (meta.deletingAt) return closeSocket(ws, CLOSE.goingAway, "deleted");
    if (att.capExpiresAt !== undefined && Date.now() >= att.capExpiresAt) return this.drop(ws, att, CLOSE.forbidden, "capability expired");
    // An owner's paste can be one big Yjs update: it is bounded by the body cap instead.
    const max = att.protocol === "yjs" && att.write && !isGuest(att.basis) ? Math.max(this.limits.wsMessageBytes, this.limits.bodyBytes) : this.limits.wsMessageBytes;
    const size = typeof raw === "string" ? (raw.length * 3 > max ? utf8ByteLength(raw) : raw.length) : raw.byteLength;
    if (size > max) return this.drop(ws, att, CLOSE.tooLarge, "message too large");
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
        if (isGuest(att.basis) && msg.update.byteLength > this.limits.yjsUpdateBytes) return this.drop(ws, att, CLOSE.tooLarge, "update too large");
        const r = this.item.applyYUpdate(att.by, msg.update, ws);
        if (!r.ok) return this.drop(ws, att, r.error.code === "bad_request" ? CLOSE_UNSUPPORTED : CLOSE.tooLarge, r.error.message);
        return;
      }
      case "awareness": {
        if (!this.allowChatter(ws)) return;
        const entries = decodeAwareness(msg.payload);
        if (!entries) return;
        const accepted = this.takeAwareness(ws, att, entries);
        if (accepted.length === 0) return;
        // Relayed to everyone, the sender included, so a lone client sees its own state.
        const frame = encodeAwarenessFrame(encodeAwareness(accepted));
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
        if (!this.allowChatter(ws)) return;
        const bytes = utf8ByteLength(JSON.stringify(msg.state));
        if (bytes > PRESENCE_STATE_BYTES) {
          return send(ws, { type: "error", code: "too_large", message: `presence state is over ${PRESENCE_STATE_BYTES} bytes` });
        }
        this.presence.set(att.peerId, msg.state);
        const small = bytes <= ATTACHMENT_PRESENCE_BYTES;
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
    if (this.tick(ws, "writes") <= this.limits.guestWritesPerSecond) return true;
    this.drop(ws, att, CLOSE.rateLimited, "too many writes");
    return false;
  }

  /** Presence and awareness frames: PRESENCE_PER_SECOND per socket; the rest are dropped. */
  private allowChatter(ws: WebSocket): boolean {
    return this.tick(ws, "chatter") <= PRESENCE_PER_SECOND;
  }

  /** Counts one frame of `kind` for this second; returns the count so far. */
  private tick(ws: WebSocket, kind: "writes" | "chatter"): number {
    const second = Math.floor(Date.now() / 1000);
    let r = this.rate.get(ws);
    if (!r || r.second !== second) {
      r = { second, writes: 0, chatter: 0 };
      this.rate.set(ws, r);
    }
    return ++r[kind];
  }

  /**
   * Records the awareness entries this socket may set and returns them: client
   * IDs it already announced, or new ones up to MAX_AWARENESS_IDS that no other
   * socket owns, with a state of at most PRESENCE_STATE_BYTES.
   */
  private takeAwareness(ws: WebSocket, att: SocketAttachment, entries: AwarenessEntry[]): AwarenessEntry[] {
    const accepted: AwarenessEntry[] = [];
    let others: Set<number> | null = null;
    for (const e of entries) {
      const mine = att.awareness.findIndex((x) => x.clientId === e.clientId);
      if (mine < 0) {
        others ??= this.awarenessOwnedElsewhere(ws);
        if (others.has(e.clientId)) continue;
      }
      if (e.state === "null") {
        if (mine >= 0) {
          att.awareness.splice(mine, 1);
          this.awareness.delete(e.clientId);
          accepted.push(e);
        }
        continue;
      }
      if (utf8ByteLength(e.state) > PRESENCE_STATE_BYTES) continue;
      if (mine >= 0) att.awareness[mine] = { clientId: e.clientId, clock: e.clock };
      else if (att.awareness.length < MAX_AWARENESS_IDS) att.awareness.push({ clientId: e.clientId, clock: e.clock });
      else continue;
      this.awareness.set(e.clientId, e);
      accepted.push(e);
    }
    if (accepted.length > 0) ws.serializeAttachment(att);
    return accepted;
  }

  /** Awareness client IDs announced by other open `_yjs` sockets (from attachments, so it survives hibernation). */
  private awarenessOwnedElsewhere(ws: WebSocket): Set<number> {
    const ids = new Set<number>();
    for (const peer of this.sockets("yjs", ws)) {
      const att = peer.deserializeAttachment() as SocketAttachment | null;
      for (const a of att?.awareness ?? []) ids.add(a.clientId);
    }
    return ids;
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
    closeSocket(ws, code, reason);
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
    for (const ws of this.ctx.getWebSockets()) closeSocket(ws, code, reason);
    this.presence.clear();
    this.awareness.clear();
    this.rate.clear();
  }

  // -------------------------------------------------------------------------
  // Fencing (PLAN §3.1)

  /** After accessVersion changed: close sockets that lost access (4003), restamp the rest. */
  fence(meta: ItemMeta): void {
    for (const ws of this.sockets(null)) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.accessVersion !== meta.accessVersion) this.refence(ws, att, meta);
    }
  }

  /**
   * Re-resolves one socket's access. Returns false when it was closed. A basis
   * either keeps its role or loses access (access.ts), so nothing is downgraded.
   */
  private refence(ws: WebSocket, att: SocketAttachment, meta: ItemMeta): boolean {
    const access = accessForBasis(meta, att.basis);
    if (!access) {
      this.drop(ws, att, CLOSE.forbidden, "access revoked");
      return false;
    }
    att.accessVersion = access.accessVersion;
    ws.serializeAttachment(att);
    return true;
  }

  // -------------------------------------------------------------------------
  // Owner-capability expiry

  /** Closes sockets whose capability has expired (4003). */
  expireCaps(now: number): void {
    for (const ws of this.sockets(null)) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.capExpiresAt !== undefined && att.capExpiresAt <= now) this.drop(ws, att, CLOSE.forbidden, "capability expired");
    }
  }

  /** The earliest capability expiry among open sockets, for the alarm. */
  nextCapExpiry(): number | null {
    let next: number | null = null;
    for (const ws of this.sockets(null)) {
      const at = (ws.deserializeAttachment() as SocketAttachment | null)?.capExpiresAt;
      if (at !== undefined) next = Math.min(next ?? Infinity, at);
    }
    return next;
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
