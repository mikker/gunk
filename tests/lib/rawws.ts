// A minimal RFC 6455 client over node:net, with the parts of the WebSocket API
// the protocol tests use.
//
// Why not the global WebSocket: Bun's and Node's fire `close` only once the
// server drops TCP. Under `wrangler dev` that takes about 30 s after a
// server-initiated close (Chromium gives up after 2 s; celld drops it at once),
// which would make every fencing check slow. This client reports the close
// frame's code as soon as the frame arrives, which is what the tests assert on.

import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";

type Listener = (e: any) => void; // any: event shapes differ per type ({ data } or { code, reason })

export class RawWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = RawWebSocket.CONNECTING;
  binaryType = "arraybuffer";
  private sock: Socket;
  private buf = Buffer.alloc(0);
  private handshaken = false;
  private fragments: Buffer[] = [];
  private fragOpcode = 0;
  private listeners = new Map<string, Set<{ fn: Listener; once: boolean }>>();

  constructor(url: string) {
    const u = new URL(url);
    if (u.protocol !== "ws:") throw new Error("RawWebSocket supports ws: only");
    const key = randomBytes(16).toString("base64");
    this.sock = connect(Number(u.port || 80), u.hostname, () => {
      this.sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    this.sock.on("data", (d) => this.onData(d));
    this.sock.on("error", () => this.finish(1006, ""));
    this.sock.on("close", () => this.finish(1006, ""));
  }

  addEventListener(type: string, fn: Listener, opts?: { once?: boolean }): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add({ fn, once: !!opts?.once });
  }

  private emit(type: string, e: object): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) {
      if (l.once) this.listeners.get(type)!.delete(l);
      l.fn(e);
    }
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== RawWebSocket.OPEN) return;
    if (typeof data === "string") this.frame(1, Buffer.from(data));
    else this.frame(2, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= RawWebSocket.CLOSING) return;
    if (this.readyState === RawWebSocket.CONNECTING) return this.finish(1006, "");
    this.readyState = RawWebSocket.CLOSING;
    this.frame(8, closePayload(code, reason));
    setTimeout(() => this.finish(code, reason), 1000).unref?.();
  }

  private frame(opcode: number, payload: Buffer): void {
    const len = payload.length;
    const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    if (len < 126) head[1] = 0x80 | len;
    else if (len < 65536) {
      head[1] = 0x80 | 126;
      head.writeUInt16BE(len, 2);
    } else {
      head[1] = 0x80 | 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    const mask = randomBytes(4);
    const body = Buffer.alloc(len);
    for (let i = 0; i < len; i++) body[i] = payload[i]! ^ mask[i & 3]!;
    this.sock.write(Buffer.concat([head, mask, body]));
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d]);
    if (!this.handshaken) {
      const end = this.buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = this.buf.subarray(0, end).toString();
      this.buf = this.buf.subarray(end + 4);
      if (!/^HTTP\/1\.1 101/.test(head)) {
        this.emit("error", {});
        return this.finish(1006, head.split("\r\n")[0] ?? "");
      }
      this.handshaken = true;
      this.readyState = RawWebSocket.OPEN;
      this.emit("open", {});
    }
    this.parseFrames();
  }

  private parseFrames(): void {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0]!;
      const b1 = this.buf[1]!;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        off = 10;
      }
      if (this.buf.length < off + len) return;
      const payload = Buffer.from(this.buf.subarray(off, off + len));
      this.buf = this.buf.subarray(off + len);
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      if (opcode === 8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString() : "";
        if (this.readyState === RawWebSocket.OPEN) this.frame(8, payload.subarray(0, 2));
        return this.finish(code, reason);
      }
      if (opcode === 9) {
        this.frame(10, payload);
        continue;
      }
      if (opcode === 10) continue;
      if (opcode !== 0) {
        this.fragOpcode = opcode;
        this.fragments = [];
      }
      this.fragments.push(payload);
      if (!fin) continue;
      const msg = Buffer.concat(this.fragments);
      this.fragments = [];
      if (this.fragOpcode === 1) this.emit("message", { data: msg.toString() });
      else this.emit("message", { data: msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength) });
    }
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === RawWebSocket.CLOSED) return;
    const wasOpen = this.handshaken;
    this.readyState = RawWebSocket.CLOSED;
    this.sock.destroy();
    if (!wasOpen) this.emit("error", {});
    this.emit("close", { code, reason });
  }
}

function closePayload(code: number, reason: string): Buffer {
  const r = Buffer.from(reason);
  const b = Buffer.alloc(2 + r.length);
  b.writeUInt16BE(code, 0);
  r.copy(b, 2);
  return b;
}
