// A tiny POSIX ustar writer and reader, enough for `toilet export` / `import`.
// Regular files only; paths over 100 bytes use a PAX `path` record. The reader
// also understands GNU long names, and skips directories and anything else.

const BLOCK = 512;
const enc = new TextEncoder();
const dec = new TextDecoder();

export type TarSink = (chunk: Uint8Array) => void | Promise<void>;

export class TarWriter {
  private written = 0;
  constructor(
    private readonly sink: TarSink,
    private readonly mtime: number = Math.floor(Date.now() / 1000),
  ) {}

  /** Bytes written so far. */
  get size(): number {
    return this.written;
  }

  async addFile(path: string, data: Uint8Array | string): Promise<void> {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    await this.header(path, bytes.byteLength);
    if (bytes.byteLength > 0) await this.write(bytes);
    await this.pad(bytes.byteLength);
  }

  /** Streams exactly `size` bytes; throws if the stream is shorter or longer. */
  async addStream(path: string, size: number, stream: ReadableStream<Uint8Array>): Promise<void> {
    await this.header(path, size);
    let seen = 0;
    for await (const chunk of stream) {
      seen += chunk.byteLength;
      if (seen > size) throw new Error(`${path}: more than the expected ${size} bytes`);
      await this.write(chunk);
    }
    if (seen !== size) throw new Error(`${path}: got ${seen} bytes, expected ${size}`);
    await this.pad(size);
  }

  /** The end-of-archive marker: two zero blocks. */
  async finish(): Promise<void> {
    await this.write(new Uint8Array(BLOCK * 2));
  }

  private async header(path: string, size: number): Promise<void> {
    const p = enc.encode(path);
    let name: Uint8Array = p;
    let prefix: Uint8Array = new Uint8Array(0);
    if (p.byteLength > 100) {
      const split = splitUstar(p);
      if (split) [prefix, name] = split;
      else {
        const pax = paxRecord("path", path);
        await this.write(ustarHeader(enc.encode("PaxHeader"), new Uint8Array(0), pax.byteLength, "x", this.mtime));
        await this.write(pax);
        await this.pad(pax.byteLength);
        name = p.subarray(0, 100);
      }
    }
    await this.write(ustarHeader(name, prefix, size, "0", this.mtime));
  }

  private async pad(size: number): Promise<void> {
    const rem = size % BLOCK;
    if (rem) await this.write(new Uint8Array(BLOCK - rem));
  }

  private async write(b: Uint8Array): Promise<void> {
    this.written += b.byteLength;
    await this.sink(b);
  }
}

/** Splits a long path at a "/" into ustar prefix (≤155 bytes) and name (≤100), or null. */
function splitUstar(p: Uint8Array): [Uint8Array, Uint8Array] | null {
  for (let i = Math.min(p.byteLength - 1, 155); i > 0; i--) {
    if (p[i] === 0x2f && p.byteLength - i - 1 <= 100 && p.byteLength - i - 1 > 0) {
      return [p.subarray(0, i), p.subarray(i + 1)];
    }
  }
  return null;
}

/** "<len> key=value\n", where len counts the whole record. */
export function paxRecord(key: string, value: string): Uint8Array {
  const body = ` ${key}=${value}\n`;
  const bodyLen = enc.encode(body).byteLength;
  const digits = String(bodyLen).length;
  let len = bodyLen + digits;
  if (String(len).length !== digits) len = bodyLen + String(len).length;
  return enc.encode(`${len}${body}`);
}

function ustarHeader(name: Uint8Array, prefix: Uint8Array, size: number, type: string, mtime: number): Uint8Array {
  const h = new Uint8Array(BLOCK);
  h.set(name.subarray(0, 100), 0);
  octal(h, 100, 8, 0o644);
  octal(h, 108, 8, 0);
  octal(h, 116, 8, 0);
  octal(h, 124, 12, size);
  octal(h, 136, 12, mtime);
  h.fill(0x20, 148, 156); // checksum placeholder: spaces
  h[156] = type.charCodeAt(0);
  h.set(enc.encode("ustar\0"), 257);
  h.set(enc.encode("00"), 263);
  h.set(prefix.subarray(0, 155), 345);
  let sum = 0;
  for (const b of h) sum += b;
  const cs = enc.encode(sum.toString(8).padStart(6, "0") + "\0 ");
  h.set(cs, 148);
  return h;
}

function octal(h: Uint8Array, off: number, len: number, n: number): void {
  const s = n.toString(8).padStart(len - 1, "0");
  if (s.length > len - 1) throw new Error(`value ${n} too large for a tar header field`);
  h.set(enc.encode(s), off);
  h[off + len - 1] = 0;
}

// ---------------------------------------------------------------------------
// Reader

export type TarEntry = { path: string; size: number; data: Blob };

/**
 * Reads the regular files of a tar archive held in a Blob (a `Bun.file()` reads
 * lazily). Each entry's data is a slice of the archive, read only when used.
 */
export async function* readTar(archive: Blob): AsyncGenerator<TarEntry> {
  let off = 0;
  let longName: string | null = null;
  while (off + BLOCK <= archive.size) {
    const h = new Uint8Array(await archive.slice(off, off + BLOCK).arrayBuffer());
    off += BLOCK;
    if (h.every((b) => b === 0)) return;
    if (!checksumOk(h)) throw new Error(`corrupt tar header at byte ${off - BLOCK}`);
    const size = parseOctal(h, 124, 12);
    const type = String.fromCharCode(h[156]!);
    const dataStart = off;
    off += Math.ceil(size / BLOCK) * BLOCK;
    if (dataStart + size > archive.size) throw new Error("tar archive is truncated");

    if (type === "x" || type === "L") {
      const raw = new Uint8Array(await archive.slice(dataStart, dataStart + size).arrayBuffer());
      longName = type === "L" ? cstring(raw, 0, raw.byteLength) : (parsePax(dec.decode(raw)).path ?? longName);
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "7") {
      if (type !== "g") longName = null;
      continue;
    }
    let path = longName;
    longName = null;
    if (path === null) {
      const name = cstring(h, 0, 100);
      const isUstar = cstring(h, 257, 6) === "ustar";
      const prefix = isUstar ? cstring(h, 345, 155) : "";
      path = prefix ? `${prefix}/${name}` : name;
    }
    yield { path: path.replace(/^(\.\/)+/, ""), size, data: archive.slice(dataStart, dataStart + size) };
  }
}

export function parsePax(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const bytes = enc.encode(s);
  while (i < bytes.byteLength) {
    let j = i;
    while (j < bytes.byteLength && bytes[j] !== 0x20) j++;
    const len = Number(dec.decode(bytes.subarray(i, j)));
    if (!Number.isInteger(len) || len <= 0) break;
    const rec = dec.decode(bytes.subarray(j + 1, i + len - 1)); // without the trailing \n
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

function checksumOk(h: Uint8Array): boolean {
  const want = parseOctal(h, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === want;
}

function parseOctal(h: Uint8Array, off: number, len: number): number {
  const s = cstring(h, off, len).trim();
  return s ? parseInt(s, 8) : 0;
}

function cstring(h: Uint8Array, off: number, len: number): string {
  let end = off;
  while (end < off + len && h[end] !== 0) end++;
  return dec.decode(h.subarray(off, end));
}
