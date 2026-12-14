// export / import: an item as a tar of meta.json, body.md, data.json and files/…,
// done entirely on the client over the public API.

import { type FileEntry, isJson, type Json, normalizeFilePath, type OwnerItemMeta, type ShareResponse } from "@goop/shared";
import { bool, oneOf, str, strs, UsageError } from "../args";
import { ApiError, type Client, filePath, itemPath } from "../client";
import { type Command, getItem, itemRef, openCapability, shareUrls } from "../context";
import { bytes } from "../format";
import { readTar, TarWriter } from "../tar";
import { currentDataRev } from "./data";
import { lifecycleInput, urlLines } from "./items";
import { remoteOnly, uploadFile } from "./push";

export const EXPORT_FORMAT = "goop-export";
export const EXPORT_VERSION = 1;

/** meta.json. The item's link tokens are left out: they are secrets, and not portable. */
export type ExportMeta = {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  source: string;
  item: Omit<OwnerItemMeta, "viewToken" | "editToken">;
  textRev: number;
  dataRev: number;
  files: FileEntry[];
};

export const exportCmd: Command = {
  name: "export",
  usage: "<item> <out.tar>|-",
  summary: "Save an item (body, data, files, meta) as a tar",
  flags: {},
  args: [2, 2],
  async run(ctx) {
    const [rawItem, out] = ctx.args.positionals as [string, string];
    const item = itemRef(rawItem);
    const client = await ctx.client();
    const snap = await getItem(client, item, { body: true, data: true });
    const { viewToken: _v, editToken: _e, ...meta } = snap.item;
    const exportMeta: ExportMeta = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      source: client.baseUrl,
      item: meta,
      textRev: snap.textRev,
      dataRev: snap.dataRev,
      files: snap.files,
    };

    const sink = out === "-" ? Bun.stdout.writer() : Bun.file(out).writer();
    const tar = new TarWriter(async (chunk) => {
      sink.write(chunk);
      await sink.flush();
    });
    try {
      await tar.addFile("meta.json", JSON.stringify(exportMeta, null, 2) + "\n");
      await tar.addFile("body.md", snap.body ?? "");
      await tar.addFile("data.json", dataJson(snap.data));
      if (snap.files.length) {
        const cap = await openCapability(client, item, { role: "read" });
        let i = 0;
        for (const f of snap.files) {
          const res = await fetch(cap.url + filePath(f.path));
          if (!res.ok || !res.body) throw new Error(`couldn't download ${f.path}: HTTP ${res.status}`);
          await tar.addStream(`files/${f.path}`, f.size, res.body);
          ctx.progress(`[${++i}/${snap.files.length}] ${f.path}`);
        }
      }
      await tar.finish();
    } finally {
      await sink.end();
    }
    if (out === "-") return;
    ctx.result({ id: item, out, files: snap.files.length, bytes: tar.size }, () => `Exported ${item} to ${out} (${snap.files.length} files, ${bytes(tar.size)}).`);
  },
};

/** data.json: the data as it is (a null root stays null); {} only if the server sent none. */
export function dataJson(data: Json | undefined): string {
  return JSON.stringify(data === undefined ? {} : data, null, 2) + "\n";
}

export type Archive = { meta: ExportMeta | null; body: string | null; data: Json | undefined; files: { path: string; data: Blob }[] };

/** Reads an export tar. meta.json is optional (a hand-made tar works); unknown entries are ignored. */
export async function readArchive(blob: Blob): Promise<Archive> {
  const a: Archive = { meta: null, body: null, data: undefined, files: [] };
  for await (const e of readTar(blob)) {
    if (e.path === "meta.json") {
      const m = JSON.parse(await e.data.text()) as ExportMeta;
      if (m.format !== EXPORT_FORMAT) throw new Error("meta.json is not a goop export");
      if (m.version > EXPORT_VERSION) throw new Error(`export version ${m.version} is newer than this CLI understands`);
      a.meta = m;
    } else if (e.path === "body.md") a.body = await e.data.text();
    else if (e.path === "data.json") {
      const v: unknown = JSON.parse(await e.data.text());
      if (!isJson(v)) throw new Error("data.json is not plain JSON");
      a.data = v;
    } else if (e.path.startsWith("files/")) {
      const r = normalizeFilePath(e.path.slice("files/".length));
      if (!r.ok) throw new Error(`bad file path in archive: ${e.path} (${r.reason})`);
      a.files.push({ path: r.path, data: e.data });
    }
  }
  return a;
}

export const importCmd: Command = {
  name: "import",
  usage: "<in.tar>|- [--id <item> [--sync]] [--title t] [--slug s] [--tag t]... [--ttl 7d|--pin] [--none|--read|--write|--keep-sharing]",
  summary: "Create an item from an export tar, or with --id overwrite an existing item's body and data and add its files",
  help:
    "A new item keeps the export's title, tags, slug (if free) and lifetime unless flags say otherwise. It is private (link access\n" +
    "none) unless --read/--write, or --keep-sharing restores the export's link access, with new links.\n" +
    "With --id, files are overlaid: the archive's are uploaded, others stay; --sync also deletes files the archive doesn't have.\n" +
    "Its link access only changes with --none/--read/--write or --keep-sharing.",
  flags: {
    id: { type: "string" },
    title: { type: "string" },
    slug: { type: "string" },
    tag: { type: "strings" },
    ttl: { type: "string" },
    pin: { type: "boolean" },
    none: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
    "keep-sharing": { type: "boolean" },
    sync: { type: "boolean" },
  },
  args: [1, 1],
  async run(ctx) {
    const src = ctx.args.positionals[0]!;
    let blob: Blob;
    if (src === "-") blob = new Blob([await Bun.stdin.arrayBuffer()]);
    else {
      const f = Bun.file(src);
      if (!(await f.exists())) throw new UsageError(`no such file: ${src}`);
      blob = f;
    }
    const keepSharing = bool(ctx.args, "keep-sharing");
    const access0 = oneOf(ctx.args, ["none", "read", "write"] as const);
    if (keepSharing && access0) throw new UsageError("use --keep-sharing or --none/--read/--write, not both");
    const sync = bool(ctx.args, "sync");
    if (sync && !str(ctx.args, "id")) throw new UsageError("--sync needs --id (a new item has no files to delete)");
    const a = await readArchive(blob);
    if (!a.meta && a.body === null && a.data === undefined && a.files.length === 0) throw new Error(`${src} has nothing to import`);
    const client = await ctx.client();
    const access = access0 ?? (keepSharing ? (a.meta?.item.linkAccess ?? "none") : undefined);
    const idArg = str(ctx.args, "id");
    const tags = strs(ctx.args, "tag");

    let id: string;
    let created = false;
    if (idArg) {
      id = itemRef(idArg);
      const patch: Record<string, unknown> = { ...lifecycleInput(ctx) };
      const title = str(ctx.args, "title");
      if (title) patch.title = title;
      const slug = str(ctx.args, "slug");
      if (slug) patch.slug = slug;
      if (tags.length) patch.tags = tags;
      if (Object.keys(patch).length) await client.json("PATCH", itemPath(id), { json: patch });
      if (access) await client.json("POST", itemPath(id, "/share"), { json: { linkAccess: access } });
      if (a.body !== null) await putBody(client, id, a.body);
      if (a.data !== undefined) {
        const rev = await currentDataRev(client, id);
        await client.json("PUT", itemPath(id, "/data"), { json: a.data, headers: { "If-Match": `"d${rev}"` } });
      }
    } else {
      const m = a.meta?.item;
      const input: Record<string, unknown> = {
        title: str(ctx.args, "title") ?? m?.title ?? "Imported",
        tags: tags.length ? tags : (m?.tags ?? []),
        linkAccess: access ?? "none",
        ...(a.body !== null ? { body: a.body } : {}),
        ...(a.data !== undefined ? { data: a.data } : {}),
      };
      const life = lifecycleInput(ctx);
      if (life.pinned || life.ttl) Object.assign(input, life);
      else if (m?.pinned) input.pinned = true;
      else if (m?.expiresAt) {
        const left = Date.parse(m.expiresAt) - Date.now();
        if (left > 0) input.ttl = `${Math.max(1, Math.ceil(left / 60_000))}m`;
        else ctx.warn("the exported item had already expired; importing it without a TTL");
      }
      const slug = str(ctx.args, "slug") ?? m?.slug ?? undefined;
      let r: ShareResponse;
      try {
        r = await client.json<ShareResponse>("POST", "/api/items", { json: slug ? { ...input, slug } : input });
      } catch (e) {
        // The export's own slug may be taken here (e.g. importing back into the same store).
        if (!(e instanceof ApiError && e.code === "conflict" && slug && !str(ctx.args, "slug"))) throw e;
        ctx.warn(`slug "${slug}" is taken; importing without one`);
        r = await client.json<ShareResponse>("POST", "/api/items", { json: input });
      }
      id = r.item.id;
      created = true;
    }

    let i = 0;
    for (const f of a.files) {
      await uploadFile(client, id, f.path, f.data);
      ctx.progress(`[${++i}/${a.files.length}] ${f.path}`);
    }
    const deleted: string[] = [];
    if (sync) {
      for (const path of remoteOnly((await getItem(client, id)).files, a.files)) {
        await client.request("DELETE", itemPath(id, `/files/${filePath(path)}`));
        deleted.push(path);
      }
    }
    const item = (await getItem(client, id)).item;
    const urls = shareUrls(client.baseUrl, item);
    ctx.result({ id, created, item, files: a.files.length, deleted, ...urls }, () => [
      `${created ? "Imported as" : "Imported into"} ${id}  ${item.title} (${a.files.length} files${deleted.length ? `, ${deleted.length} deleted` : ""}).`,
      ...deleted.map((p) => `deleted ${p}`),
      ...urlLines(urls),
    ]);
  },
};

async function putBody(client: Client, id: string, body: string): Promise<void> {
  const res = await client.request("GET", itemPath(id, "/text"));
  await res.body?.cancel();
  const etag = res.headers.get("etag");
  if (!etag) throw new Error("the server sent no text revision");
  await client.request("PUT", itemPath(id, "/text"), { body, headers: { "Content-Type": "text/markdown; charset=utf-8", "If-Match": etag } });
}
