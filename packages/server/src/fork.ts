// POST /api/items/:item/fork: a new item, owned by the caller, with a copy of
// the item's body (as text), data and files, its title, icon and tags. It
// starts private unless the request says otherwise (the fields of
// POST /api/items), and records `forkedFrom`. History, comments, the slug and
// the pin stay with the original.
//
// Who may fork: whoever may read the item over /api (ItemDO.getItem checks),
// except read-only tokens (handleApi: a fork is a write).
//
// Order, so a failure leaves nothing visible: read the original, copy its files
// in R2 under the new ID (nothing can reach them before the item exists), then
// create the item with their manifest in one ItemDO call, which checks them
// against the storage limits. If anything fails after the copy began, the
// copies are deleted.

import { type Caller, filesKey, type FileEntry, LIMITS, mintId } from "@gunk/shared";
import { type Ctx, itemStub, readJsonObject, unwrap } from "./context";
import { createMinted, newItemFields } from "./api";
import type { Authed } from "./principals";

/** Files copied at once. */
const COPY_CONCURRENCY = 6;

export async function forkItem(c: Ctx, a: Authed, id: string, caller: Caller): Promise<Response> {
  const b = await readJsonObject(c.request);
  const src = unwrap(await itemStub(c.env, id).getItem(caller, { body: true, data: true }));
  const { meta } = src;
  const fields = await newItemFields(c, a.p, b, { title: forkTitle(meta.title), tags: meta.tags, orgAccess: "none" });

  const forkId = await mintId(await c.key());
  const copied: string[] = [];
  const undo = () => deleteKeys(c.env.FILES, copied);
  let files: FileEntry[];
  try {
    files = await copyFiles(c.env.FILES, id, forkId, src.files, copied);
  } catch (e) {
    await undo().catch(() => {});
    throw e;
  }
  return createMinted(
    c,
    {
      id: forkId,
      ...fields,
      ...(meta.icon && { icon: meta.icon }),
      body: src.body ?? "",
      ...(src.data !== undefined && { data: src.data }),
      files,
      forkedFrom: id,
      by: a.by,
    },
    undo,
  );
}

/** "Notes" -> "Notes (fork)"; a fork of a fork stays "Notes (fork)". A long title is cut to make room. */
export function forkTitle(title: string): string {
  const base = title.trim() || "Untitled";
  if (base.endsWith("(fork)")) return base;
  const suffix = " (fork)";
  return `${base.slice(0, LIMITS.titleMaxLength - suffix.length).trimEnd()}${suffix}`;
}

/**
 * Copies each file's bytes from `from`'s prefix to `to`'s, a few at a time,
 * and returns the new manifest. R2 has no server-side copy in the Workers
 * binding, so each object streams through the Worker (never through the
 * client). A file deleted from the original meanwhile is left out. Every key
 * written goes into `copied`, so the caller can undo a partial copy.
 */
async function copyFiles(bucket: R2Bucket, from: string, to: string, files: FileEntry[], copied: string[]): Promise<FileEntry[]> {
  const out: (FileEntry | null)[] = new Array(files.length).fill(null);
  let next = 0;
  const worker = async () => {
    try {
      await copyNext();
    } catch (e) {
      next = files.length; // the others stop after their current file
      throw e;
    }
  };
  const copyNext = async () => {
    while (next < files.length) {
      const i = next++;
      const f = files[i]!;
      const obj = await bucket.get(filesKey(from, f.path));
      if (!obj) continue;
      const key = filesKey(to, f.path);
      copied.push(key);
      let body: ReadableStream<Uint8Array> | string = "";
      if (obj.size > 0) {
        const fixed = new FixedLengthStream(obj.size);
        obj.body.pipeTo(fixed.writable).catch(() => {}); // surfaces through put()
        body = fixed.readable;
      }
      const put = await bucket.put(key, body, { httpMetadata: { contentType: f.contentType } });
      out[i] = { path: f.path, contentType: f.contentType, size: put.size, etag: put.etag, updatedAt: put.uploaded.toISOString() };
    }
  };
  // Settled, so no copy is still under way when the caller undoes them.
  const runs = await Promise.allSettled(Array.from({ length: Math.min(COPY_CONCURRENCY, files.length) }, worker));
  const failed = runs.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
  return out.filter((f): f is FileEntry => f !== null);
}

async function deleteKeys(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}
