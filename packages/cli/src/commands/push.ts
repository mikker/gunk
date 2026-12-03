import { basename, resolve } from "node:path";
import type { FileEntry, OwnerItemMeta } from "@toilet/shared";
import { bool, int, oneOf, str, strs, UsageError } from "../args";
import { type Client, filePath, itemPath } from "../client";
import { type Command, getItem, itemRef, openCapability, type ShareResult, shareUrls } from "../context";
import { bytes } from "../format";
import { collectFiles, type LocalFile } from "../walk";
import { lifecycleInput, urlLines } from "./items";

const CONCURRENCY = 4;

export const push: Command = {
  name: "push",
  usage: "<file-or-dir> [--id <item>] [--title t] [--slug s] [--tag t]... [--ttl 7d|--pin] [--read|--write] [--sync]",
  summary: "Upload a file or a folder (an HTML app, images, …) to an item; creates one without --id",
  help:
    "Overlays by default; --sync also deletes remote files that aren't here. A folder's index.html is served at the item's URL.\n" +
    "Skips .git, node_modules and .DS_Store.",
  flags: {
    id: { type: "string" },
    title: { type: "string" },
    slug: { type: "string" },
    tag: { type: "strings" },
    ttl: { type: "string" },
    pin: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
    none: { type: "boolean" },
    sync: { type: "boolean" },
    concurrency: { type: "string" },
  },
  args: [1, 1],
  async run(ctx) {
    const target = ctx.args.positionals[0]!;
    const files = await collectFiles(target);
    if (files.length === 0) throw new UsageError(`nothing to push in ${target}`);
    const access = oneOf(ctx.args, ["none", "read", "write"] as const);
    const client = await ctx.client();
    const idArg = str(ctx.args, "id");

    let id: string;
    let created = false;
    if (idArg) {
      id = itemRef(idArg);
      const patch: Record<string, unknown> = { ...lifecycleInput(ctx) };
      const title = str(ctx.args, "title");
      if (title) patch.title = title;
      const slug = str(ctx.args, "slug");
      if (slug) patch.slug = slug;
      const tags = strs(ctx.args, "tag");
      if (tags.length) patch.tags = tags;
      if (Object.keys(patch).length) await client.json("PATCH", itemPath(id), { json: patch });
    } else {
      const input: Record<string, unknown> = {
        title: str(ctx.args, "title") ?? basename(resolve(target)),
        linkAccess: access ?? "none",
        ...lifecycleInput(ctx),
      };
      const slug = str(ctx.args, "slug");
      if (slug) input.slug = slug;
      const tags = strs(ctx.args, "tag");
      if (tags.length) input.tags = tags;
      const r = await client.json<ShareResult>("POST", "/api/items", { json: input });
      id = r.item.id;
      created = true;
      ctx.progress(`Created ${id}`);
    }

    const total = files.reduce((n, f) => n + f.size, 0);
    const concurrency = int(ctx.args, "concurrency") ?? CONCURRENCY;
    const uploaded = await uploadAll(
      client,
      id,
      files,
      (done, sent, f) => ctx.progress(`[${done}/${files.length}] ${bytes(sent)}/${bytes(total)}  ${f.path}`),
      Math.max(1, concurrency),
    );

    const deleted: string[] = [];
    if (bool(ctx.args, "sync")) {
      const local = new Set(files.map((f) => f.path));
      const snap = await getItem(client, id);
      for (const f of snap.files) {
        if (local.has(f.path)) continue;
        await client.request("DELETE", itemPath(id, `/files/${filePath(f.path)}`));
        deleted.push(f.path);
        ctx.progress(`deleted ${f.path}`);
      }
    }

    let item: OwnerItemMeta;
    if (idArg && access) item = (await client.json<ShareResult>("POST", itemPath(id, "/share"), { json: { linkAccess: access } })).item;
    else item = (await getItem(client, id)).item;
    const urls = shareUrls(client.baseUrl, item);
    const open = await openCapability(client, id);

    const result = { id, created, item, files: uploaded, deleted, bytes: total, ownerUrl: open.url, ownerUrlExpiresAt: open.expiresAt, ...urls };
    ctx.result(result, () => [
      `${created ? "Created" : "Updated"} ${id}  ${item.title}: ${files.length} file${files.length === 1 ? "" : "s"}, ${bytes(total)}` +
        (deleted.length ? `, ${deleted.length} deleted` : ""),
      `open: ${open.url}  (owner link, expires ${new Date(open.expiresAt).toLocaleString()})`,
      ...urlLines(urls),
      ...(urls.viewUrl ? [] : ["(not shared: `toilet share " + id + " --read` for a link)"]),
    ]);
  },
};

/** Uploads with bounded concurrency, one streamed PUT per file (with Content-Length). */
export async function uploadAll(
  client: Client,
  id: string,
  files: LocalFile[],
  onProgress: (done: number, sentBytes: number, f: LocalFile) => void = () => {},
  concurrency = CONCURRENCY,
): Promise<FileEntry[]> {
  const out: FileEntry[] = new Array(files.length);
  let next = 0;
  let done = 0;
  let sent = 0;
  async function worker(): Promise<void> {
    while (next < files.length) {
      const i = next++;
      const f = files[i]!;
      out[i] = await uploadFile(client, id, f.path, Bun.file(f.abs), f.size);
      done++;
      sent += f.size;
      onProgress(done, sent, f);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return out;
}

/** PUT one file. A Blob body (a Bun.file or a tar slice) is streamed with its Content-Length. */
export async function uploadFile(client: Client, id: string, path: string, data: Blob, size = data.size): Promise<FileEntry> {
  const r = await client.json<{ file: FileEntry }>("PUT", itemPath(id, `/files/${filePath(path)}`), {
    body: data,
    // The server types files by extension; ours only counts for extensions it doesn't know.
    headers: { "Content-Length": String(size), "Content-Type": data.type || "application/octet-stream" },
  });
  return r.file;
}
