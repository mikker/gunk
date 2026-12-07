// Item files on R2 (PLAN §2.3, §4.3, §5.1): streamed uploads with the
// single-file limit enforced while streaming, and downloads with range support.
// The ItemDO `files` table is the manifest; R2 holds the bytes at filesKey().

import {
  type Caller,
  contentTypeFor,
  errorResponse,
  type FileEntry,
  filesKey,
  type ItemDORpc,
  type RpcError,
} from "@gunk/shared";

// ---------------------------------------------------------------------------
// Streaming limit

export class TooLargeError extends Error {
  override readonly name = "TooLargeError";
}

/** A pass-through stream that errors with TooLargeError once more than `max` bytes went through. */
export function limitStream(max: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > max) controller.error(new TooLargeError(`more than ${max} bytes`));
      else controller.enqueue(chunk);
    },
  });
}

// ---------------------------------------------------------------------------
// R2 key length

/** R2 rejects keys over 1024 bytes. */
export const MAX_R2_KEY_BYTES = 1024;

const utf8 = new TextEncoder();

/**
 * The longest path (UTF-8 bytes) item `id` can store: paths.ts allows 1024
 * bytes, but the `items/<id>/files/` prefix counts toward R2's key limit too.
 */
export function maxPathBytes(id: string): number {
  return MAX_R2_KEY_BYTES - utf8.encode(filesKey(id, "")).byteLength;
}

/** Whether filesKey(id, path) fits in an R2 key. */
export function keyFits(key: string): boolean {
  return utf8.encode(key).byteLength <= MAX_R2_KEY_BYTES;
}

// ---------------------------------------------------------------------------
// Upload

export type RpcErrorResponder = (e: RpcError) => Response;

/**
 * PUT /api/items/:id/files/*path. Needs Content-Length (R2 needs a known length
 * to stream; every CLI and browser upload sends one). Order: size check, ItemDO
 * pre-flight (live, item quota), stream to R2 through the limit, record in the
 * manifest.
 */
export async function putFile(opts: {
  request: Request;
  bucket: R2Bucket;
  item: Pick<ItemDORpc, "checkFileUpload" | "putFile" | "deleteFile">;
  id: string;
  path: string;
  caller: Caller;
  rpcError: RpcErrorResponder;
  /** The single-file limit in force: Limits.fileBytes (MAX_FILE_BYTES). */
  maxBytes: number;
}): Promise<Response> {
  const { request, bucket, item, id, path, caller, rpcError, maxBytes: max } = opts;
  const key = filesKey(id, path);
  if (!keyFits(key)) {
    const limit = maxPathBytes(id);
    return errorResponse("bad_request", `file path is too long: at most ${limit} bytes (UTF-8)`, { details: { limit } });
  }
  const size = parseContentLength(request.headers.get("Content-Length"));
  if (size === null) return errorResponse("bad_request", "Content-Length is required");
  if (size > max) return errorResponse("too_large", `file is larger than ${max} bytes`, { details: { limit: max } });

  const pre = await item.checkFileUpload(caller, { path, size });
  if (!pre.ok) return rpcError(pre.error);

  // The extension wins: fetch() labels any string body text/plain, which would
  // turn index.html into text. The client's type is used for unknown extensions.
  const guessed = contentTypeFor(path);
  const contentType = guessed !== "application/octet-stream" ? guessed : (requestContentType(request) ?? guessed);
  let object: R2Object | null;
  try {
    let body: ReadableStream<Uint8Array> | string = "";
    if (size > 0 && request.body) {
      const fixed = new FixedLengthStream(size);
      // pipeTo's rejection surfaces through put(); swallow it here to avoid an unhandled rejection.
      request.body.pipeThrough(limitStream(Math.min(size, max))).pipeTo(fixed.writable).catch(() => {});
      body = fixed.readable;
    }
    object = await bucket.put(key, body, { httpMetadata: { contentType } });
  } catch (e) {
    if (e instanceof TooLargeError || /larger|exceed|too large/i.test(String(e))) {
      return errorResponse("too_large", `file is larger than ${max} bytes`, { details: { limit: max } });
    }
    return errorResponse("bad_request", "upload failed: body did not match Content-Length");
  }
  if (!object) return errorResponse("internal", "R2 refused the write");

  const entry: FileEntry = {
    path,
    contentType,
    size: object.size,
    etag: object.etag,
    updatedAt: object.uploaded.toISOString(),
  };
  const res = await item.putFile(caller, entry);
  if (!res.ok) {
    // ItemDO refused the new bytes after R2 took them (the item was deleted, or a
    // concurrent upload used up the quota). R2 has already replaced any previous
    // version at this key, so neither old nor new can stay: drop the manifest row
    // (if there was one) and the bytes, so the manifest never names bytes it didn't record.
    const hadRow = (await item.deleteFile(caller, path).catch(() => null))?.ok === true;
    await bucket.delete(key).catch(() => {});
    if (!hadRow) return rpcError(res.error);
    return rpcError({
      ...res.error,
      message: `${res.error.message}; the upload had already replaced the previous version, so the file was removed`,
      details: { ...res.error.details, removed: path },
    });
  }
  return Response.json({ file: entry, summary: res.value });
}

/** DELETE /api/items/:id/files/*path: manifest first, then the bytes. */
export async function deleteFile(opts: {
  bucket: R2Bucket;
  item: Pick<ItemDORpc, "deleteFile">;
  id: string;
  path: string;
  caller: Caller;
  rpcError: RpcErrorResponder;
}): Promise<Response> {
  const res = await opts.item.deleteFile(opts.caller, opts.path);
  if (!res.ok) return opts.rpcError(res.error);
  await opts.bucket.delete(filesKey(opts.id, opts.path));
  return Response.json({ deleted: opts.path, summary: res.value });
}

export function parseContentLength(v: string | null): number | null {
  if (v === null || !/^\d{1,16}$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isSafeInteger(n) ? n : null;
}

function requestContentType(request: Request): string | null {
  const ct = request.headers.get("Content-Type")?.trim();
  if (!ct || ct.length > 200 || /[\r\n]/.test(ct)) return null;
  const base = ct.split(";")[0]!.trim().toLowerCase();
  // Generic types say nothing; guess from the extension instead.
  if (base === "application/octet-stream" || base === "application/x-www-form-urlencoded" || !base.includes("/")) return null;
  return ct;
}

// ---------------------------------------------------------------------------
// Download

export type ByteRange = { offset: number; length: number };

/**
 * Parses a single-range `Range` header against an object of `size` bytes.
 * Returns null to serve the whole object (absent, malformed, multi-range, or a
 * zero-byte object), or "unsatisfiable" for 416.
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (size === 0) return null;
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const start = Number(a);
  if (start >= size) return "unsatisfiable";
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (end < start) return null;
  return { offset: start, length: end - start + 1 };
}

/**
 * Serves an R2 object (GET or HEAD), with single-range support. Returns null
 * when the object doesn't exist. The caller adds the response header policy.
 */
export async function serveObject(bucket: R2Bucket, key: string, request: Request, pathForType: string): Promise<Response | null> {
  if (!keyFits(key)) return null;
  const head = request.method.toUpperCase() === "HEAD";
  const rangeHeader = request.headers.get("Range");

  if (head || rangeHeader) {
    const meta = await bucket.head(key);
    if (!meta) return null;
    const range = parseRange(rangeHeader, meta.size);
    if (range === "unsatisfiable") {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${meta.size}`, "Accept-Ranges": "bytes" },
      });
    }
    if (head) {
      const h = objectHeaders(meta, pathForType);
      if (range) setRange(h, range, meta.size);
      else h.set("Content-Length", String(meta.size));
      return new Response(null, { status: range ? 206 : 200, headers: h });
    }
    if (range) {
      const obj = await bucket.get(key, { range });
      if (!obj) return null;
      const h = objectHeaders(obj, pathForType);
      setRange(h, range, obj.size);
      return new Response(obj.body, { status: 206, headers: h });
    }
  }

  const obj = await bucket.get(key);
  if (!obj) return null;
  const h = objectHeaders(obj, pathForType);
  h.set("Content-Length", String(obj.size));
  return new Response(obj.body, { status: 200, headers: h });
}

function objectHeaders(obj: R2Object, pathForType: string): Headers {
  const h = new Headers();
  h.set("Content-Type", obj.httpMetadata?.contentType ?? contentTypeFor(pathForType));
  h.set("ETag", obj.httpEtag);
  h.set("Accept-Ranges", "bytes");
  return h;
}

function setRange(h: Headers, r: ByteRange, size: number): void {
  h.set("Content-Range", `bytes ${r.offset}-${r.offset + r.length - 1}/${size}`);
  h.set("Content-Length", String(r.length));
}
