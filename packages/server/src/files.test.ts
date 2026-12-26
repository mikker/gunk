import { expect, test } from "bun:test";
import { type Caller, LIMITS, MAX_FILE_PATH_BYTES, normalizeFilePath, type FileEntry, type FilesSummary, filesKey, type RpcResult } from "@gunk/shared";
import { filePrecondition, limitStream, parseContentLength, parseRange, putFile, TooLargeError } from "./files";

test("parseRange", () => {
  expect(parseRange(null, 100)).toBeNull();
  expect(parseRange("bytes=0-9", 100)).toEqual({ offset: 0, length: 10 });
  expect(parseRange("bytes=90-", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=90-500", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=-10", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=-500", 100)).toEqual({ offset: 0, length: 100 });
  expect(parseRange("bytes=100-", 100)).toBe("unsatisfiable");
  expect(parseRange("bytes=-0", 100)).toBe("unsatisfiable");
  expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
  expect(parseRange("items=0-1", 100)).toBeNull();
  expect(parseRange("bytes=5-1", 100)).toBeNull();
  expect(parseRange("bytes=0-1", 0)).toBeNull();
});

test("parseContentLength", () => {
  expect(parseContentLength("12")).toBe(12);
  expect(parseContentLength("0")).toBe(0);
  expect(parseContentLength(null)).toBeNull();
  expect(parseContentLength("-1")).toBeNull();
  expect(parseContentLength("1e3")).toBeNull();
});

test("filePrecondition", () => {
  const req = (h: Record<string, string>) => new Request("https://x/", { headers: h });
  expect(filePrecondition(req({}))).toBeUndefined();
  expect(filePrecondition(req({ "If-Match": '"abc"' }))).toBe("abc");
  expect(filePrecondition(req({ "If-None-Match": "*" }))).toBeNull();
  for (const h of [{ "If-Match": "*" }, { "If-Match": 'W/"abc"' }, { "If-Match": '"a", "b"' }, { "If-None-Match": '"abc"' }, { "If-Match": '"a"', "If-None-Match": "*" }] as Record<string, string>[]) {
    expect(filePrecondition(req(h))).toBe("invalid");
  }
});

async function drain(s: ReadableStream<Uint8Array>): Promise<number> {
  let n = 0;
  for await (const c of s) n += c.byteLength;
  return n;
}

test("limitStream passes up to the limit and errors past it", async () => {
  const src = (n: number) => new Response(new Uint8Array(n)).body!;
  expect(await drain(src(10).pipeThrough(limitStream(10)))).toBe(10);
  await expect(drain(src(11).pipeThrough(limitStream(10)))).rejects.toBeInstanceOf(TooLargeError);
});

// ---------------------------------------------------------------------------
// putFile against fakes (empty bodies: no FixedLengthStream outside workerd)

const ID = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // shape only; files.ts doesn't verify IDs
const caller: Caller = { grant: { kind: "user", uid: "usr_owner", admin: true, teams: {}, scope: "admin" }, by: { actor: "owner" } };

function fakes(opts: { rows?: string[]; putFile?: RpcResult<FilesSummary> } = {}) {
  const calls: string[] = [];
  const rows = new Set(opts.rows ?? []);
  const objects = new Map<string, string>();
  const summary: FilesSummary = { fileCount: 0, totalBytes: 0, hasIndexHtml: false };
  const item = {
    async checkFileUpload(_c: Caller, i: { path: string }) {
      calls.push(`check ${i.path.length}`);
      return { ok: true, value: { ok: true } } as RpcResult<{ ok: true }>;
    },
    async putFile(_c: Caller, e: FileEntry) {
      calls.push(`put ${e.path.length}`);
      const r = opts.putFile ?? ({ ok: true, value: summary } as RpcResult<FilesSummary>);
      if (r.ok) rows.add(e.path);
      return r;
    },
    async deleteFile(_c: Caller, p: string) {
      calls.push("deleteRow");
      if (!rows.delete(p)) return { ok: false, error: { code: "not_found", message: "no such file" } } as RpcResult<FilesSummary>;
      return { ok: true, value: summary } as RpcResult<FilesSummary>;
    },
  };
  const bucket = {
    async put(key: string, body: string) {
      calls.push("r2.put");
      objects.set(key, body);
      return { size: body.length, etag: "e", uploaded: new Date(0) };
    },
    async delete(key: string) {
      calls.push("r2.delete");
      objects.delete(key);
    },
    async head() {
      calls.push("r2.head");
      return null;
    },
    async get() {
      calls.push("r2.get");
      return null;
    },
  } as unknown as R2Bucket;
  return { item, bucket, calls, rows, objects };
}

const upload = (path: string) =>
  new Request("https://gunk.test/api/items/x/files/" + path, { method: "PUT", headers: { "Content-Length": "0" }, body: "" });

test("the longest path normalizeFilePath allows fits in an R2 key", async () => {
  const { item, bucket, objects } = fakes();
  const longest = "a".repeat(MAX_FILE_PATH_BYTES);
  expect(normalizeFilePath(longest).ok).toBe(true);
  expect(new TextEncoder().encode(filesKey(ID, longest)).byteLength).toBe(1024);
  expect((await putFile({ request: upload(longest), bucket, item, id: ID, path: longest, caller, maxBytes: LIMITS.fileBytes })).status).toBe(200);
  expect(objects.has(filesKey(ID, longest))).toBe(true);
});

const tooLarge = { ok: false, error: { code: "too_large", message: "item files would exceed 1 bytes" } } as RpcResult<FilesSummary>;

test("an overwrite the manifest rejects removes both the row and the bytes", async () => {
  const { item, bucket, calls, rows, objects } = fakes({ rows: ["a.txt"], putFile: tooLarge });
  objects.set(filesKey(ID, "a.txt"), "old");
  const r = await putFile({ request: upload("a.txt"), bucket, item, id: ID, path: "a.txt", caller, maxBytes: LIMITS.fileBytes });
  expect(r.status).toBe(413);
  const body = (await r.json()) as { error: { message: string; details: { removed: string } } };
  expect(body.error.message).toContain("was removed");
  expect(body.error.details.removed).toBe("a.txt");
  expect(rows.has("a.txt")).toBe(false);
  expect(objects.has(filesKey(ID, "a.txt"))).toBe(false);
  expect(calls).toEqual(["check 5", "r2.put", "put 5", "deleteRow", "r2.delete"]);
});

test("a new file the manifest rejects leaves no bytes behind", async () => {
  const { item, bucket, rows, objects } = fakes({ putFile: tooLarge });
  const r = await putFile({ request: upload("b.txt"), bucket, item, id: ID, path: "b.txt", caller, maxBytes: LIMITS.fileBytes });
  expect(r.status).toBe(413);
  expect(((await r.json()) as { error: { message: string } }).error.message).toBe("item files would exceed 1 bytes");
  expect(rows.size).toBe(0);
  expect(objects.size).toBe(0);
});

test("the size check uses the maxBytes it's given, before any work", async () => {
  const { item, bucket, calls } = fakes();
  const sized = (n: number) =>
    new Request("https://gunk.test/api/items/x/files/big.bin", { method: "PUT", headers: { "Content-Length": String(n) }, body: "x".repeat(n) });
  const r = await putFile({ request: sized(11), bucket, item, id: ID, path: "big.bin", caller, maxBytes: 10 });
  expect(r.status).toBe(413);
  expect(((await r.json()) as { error: { details: { limit: number } } }).error.details.limit).toBe(10);
  expect(calls).toEqual([]);
});
