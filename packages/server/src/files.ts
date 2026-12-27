// Item files on R2 (PLAN §2.3, §4.3, §5.1): streamed uploads with the
// single-file limit enforced while streaming, and downloads with range support.
// The ItemDO `files` table is the manifest; R2 holds the bytes at filesKey().

import {
  type Caller,
  contentTypeFor,
  errorResponse,
  type FileEntry,
  filesKey,
  type FilesSummary,
  type ItemDORpc,
  rpcErrorResponse,
  type RpcError,
  type RpcResult,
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
// Upload

/**
 * The file precondition of a request: `If-Match: "<etag>"` (the file is at that R2 etag, as its
 * GET's ETag says), `If-None-Match: *` (there's no such file; PUT only), or none (undefined).
 * "invalid" for anything else: a list, a weak ETag, `If-Match: *`.
 */
export function filePrecondition(request: Request): string | null | undefined | "invalid" {
  const match = request.headers.get("If-Match");
  const none = request.headers.get("If-None-Match");
  if (match !== null && none !== null) return "invalid";
  if (none !== null) return none.trim() === "*" ? null : "invalid";
  if (match === null) return undefined;
  const m = /^"([^"]+)"$/.exec(match.trim());
  return m ? m[1]! : "invalid";
}

const badPrecondition = () => errorResponse("bad_request", 'use If-Match: "<etag>" or If-None-Match: *');

/**
 * PUT /api/items/:id/files/*path. Needs Content-Length (R2 needs a known length
 * to stream; every CLI and browser upload sends one). Order: size check, ItemDO
 * pre-flight (live, item quota, the precondition), stream to R2 through the limit,
 * record in the manifest.
 */
export async function putFile(opts: {
  request: Request;
  bucket: R2Bucket;
  item: Pick<ItemDORpc, "checkFileUpload" | "putFile" | "deleteFile">;
  id: string;
  path: string;
  caller: Caller;
  /** The single-file limit in force: Limits.fileBytes (MAX_FILE_BYTES). */
  maxBytes: number;
}): Promise<Response> {
  const { request, bucket, item, id, path, caller, maxBytes: max } = opts;
  // `path` is normalized (paths.ts), so the key fits in R2's 1024 bytes.
  const key = filesKey(id, path);
  const size = parseContentLength(request.headers.get("Content-Length"));
  if (size === null) return errorResponse("bad_request", "Content-Length is required");
  if (size > max) return errorResponse("too_large", `file is larger than ${max} bytes`, { details: { limit: max } });
  const ifMatch = filePrecondition(request);
  if (ifMatch === "invalid") return badPrecondition();

  const pre = await item.checkFileUpload(caller, { path, size, ...(ifMatch !== undefined ? { ifMatch } : {}) });
  if (!pre.ok) return rpcErrorResponse(pre.error);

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
    object = await bucket.put(key, body, { httpMetadata: { contentType }, ...onlyIf(ifMatch) });
  } catch (e) {
    if (e instanceof TooLargeError || /larger|exceed|too large/i.test(String(e))) {
      return errorResponse("too_large", `file is larger than ${max} bytes`, { details: { limit: max } });
    }
    return errorResponse("bad_request", "upload failed: body did not match Content-Length");
  }
  if (!object) return rpcErrorResponse(refused(path, ifMatch));
  const r = await record(bucket, item, key, caller, path, object, contentType);
  return r.ok ? Response.json(r.value) : rpcErrorResponse(r.error);
}

/**
 * Writes `bytes` as the file at `path`, as PUT does (the pre-flight, R2, the manifest), for a
 * caller inside the Worker (the agent's file tools). `ifMatch` as in checkFileUpload. The
 * content type is the extension's, else `contentType`.
 */
export async function writeFile(opts: {
  bucket: R2Bucket;
  item: Pick<ItemDORpc, "checkFileUpload" | "putFile" | "deleteFile">;
  id: string;
  path: string;
  caller: Caller;
  bytes: Uint8Array;
  contentType: string;
  ifMatch?: string | null;
}): Promise<RpcResult<{ file: FileEntry; summary: FilesSummary }>> {
  const { bucket, item, path, caller, bytes } = opts;
  const pre = await item.checkFileUpload(caller, { path, size: bytes.byteLength, ...(opts.ifMatch !== undefined ? { ifMatch: opts.ifMatch } : {}) });
  if (!pre.ok) return pre;
  const guessed = contentTypeFor(path);
  const contentType = guessed !== "application/octet-stream" ? guessed : opts.contentType;
  const key = filesKey(opts.id, path);
  const object = await bucket.put(key, bytes, { httpMetadata: { contentType }, ...onlyIf(opts.ifMatch) });
  if (!object) return { ok: false, error: refused(path, opts.ifMatch) };
  return record(bucket, item, key, caller, path, object, contentType);
}

/**
 * The file precondition again, for R2 itself: the manifest check in checkFileUpload answers
 * most requests early, but two writers can both pass it, so the write is conditional too and
 * only one of them lands. R2 refuses with null, before anything is written.
 */
function onlyIf(ifMatch: string | null | undefined): Pick<R2PutOptions, "onlyIf"> {
  if (ifMatch === undefined) return {};
  return { onlyIf: ifMatch === null ? { etagDoesNotMatch: "*" } : { etagMatches: ifMatch } };
}

/** Why R2 returned null for a put: the precondition failed there (as checkFileMatch says it), else R2 refused. */
function refused(path: string, ifMatch: string | null | undefined): RpcError {
  if (ifMatch === undefined) return { code: "internal", message: "R2 refused the write" };
  return { code: "conflict", message: ifMatch === null ? "the file exists" : "the file changed or is gone", details: { path } };
}

/** Records the object R2 just took at `key` in the manifest; when ItemDO refuses, removes it (below). */
async function record(
  bucket: R2Bucket,
  item: Pick<ItemDORpc, "putFile" | "deleteFile">,
  key: string,
  caller: Caller,
  path: string,
  object: R2Object,
  contentType: string,
): Promise<RpcResult<{ file: FileEntry; summary: FilesSummary }>> {
  const entry: FileEntry = {
    path,
    contentType,
    size: object.size,
    etag: object.etag,
    updatedAt: object.uploaded.toISOString(),
  };
  const res = await item.putFile(caller, entry);
  if (res.ok) return { ok: true, value: { file: entry, summary: res.value } };
  // ItemDO refused the new bytes after R2 took them (the item was deleted, or a
  // concurrent upload used up the quota). R2 has already replaced any previous
  // version at this key, so neither old nor new can stay: drop the manifest row
  // (if there was one) and the bytes, so the manifest never names bytes it didn't record.
  const hadRow = (await item.deleteFile(caller, path).catch(() => null))?.ok === true;
  await bucket.delete(key).catch(() => {});
  if (!hadRow) return { ok: false, error: res.error };
  return {
    ok: false,
    error: {
      ...res.error,
      message: `${res.error.message}; the upload had already replaced the previous version, so the file was removed`,
      details: { ...res.error.details, removed: path },
    },
  };
}

/** DELETE /api/items/:id/files/*path: manifest first (with If-Match, only at that etag), then the bytes. */
export async function deleteFile(opts: {
  request: Request;
  bucket: R2Bucket;
  item: Pick<ItemDORpc, "deleteFile">;
  id: string;
  path: string;
  caller: Caller;
}): Promise<Response> {
  const ifMatch = filePrecondition(opts.request);
  if (ifMatch === "invalid" || ifMatch === null) return badPrecondition();
  const res = await opts.item.deleteFile(opts.caller, opts.path, ifMatch !== undefined ? { ifMatch } : {});
  if (!res.ok) return rpcErrorResponse(res.error);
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
