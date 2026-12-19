import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { DocumentIcon, FileEntry, OwnerItemMeta, ShareResponse } from "@gunk/shared";
import { ACCESS_FLAGS, ACCESS_HELP, createAccessInput, shareAccessInput } from "../access";
import { bool, int, oneOf, str, strs, UsageError } from "../args";
import { type Client, filePath, itemPath } from "../client";
import { type Command, getItem, itemRef, shareUrls, tryOpenCapability } from "../context";
import { bytes } from "../format";
import { collectFiles, type LocalFile } from "../walk";
import { lifecycleInput, sharedWith, urlLines } from "./items";

const CONCURRENCY = 4;

/** `--icon`: "none" clears it, a lower-case-and-dashes name is a Phosphor icon, anything else an emoji (the server checks). */
export function iconFlag(v: string | undefined): DocumentIcon | null | undefined {
  if (v === undefined) return undefined;
  if (v === "none") return null;
  return /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(v) ? { kind: "phosphor", value: v } : { kind: "emoji", value: v };
}

export const push: Command = {
  name: "push",
  usage:
    "<file-or-dir> [--id <item>] [--title t] [--icon i] [--slug s] [--tag t]... [--ttl 7d|--pin] [--read|--write] [--sync] [--dry-run]\n" +
    "       [--team <team>] [--team-access none|read|write] [--org-access none|read|write] [--private]",
  summary: "Upload a file or a folder (an HTML app, images, …) to an item; creates one without --id",
  help:
    "Overlays by default; --sync (folders only) also deletes remote files that aren't here, and lists them.\n" +
    "--dry-run lists what would be uploaded and deleted, and changes nothing. A folder's index.html is served at the item's URL.\n" +
    "--icon is one emoji or a Phosphor icon name (rocket, chart-bar, …), or none: the dashboard's and the home screen's.\n" +
    "Skips .git, node_modules, .DS_Store, and symlinks that lead outside the folder.\n" +
    ACCESS_HELP +
    "\nWith --id, --team/--team-access/--org-access change the item's sharing like `gunk share` (the default team isn't used).",
  flags: {
    ...ACCESS_FLAGS,
    private: { type: "boolean" },
    id: { type: "string" },
    title: { type: "string" },
    icon: { type: "string" },
    slug: { type: "string" },
    tag: { type: "strings" },
    ttl: { type: "string" },
    pin: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
    none: { type: "boolean" },
    sync: { type: "boolean" },
    "dry-run": { type: "boolean" },
    concurrency: { type: "string" },
  },
  args: [1, 1],
  async run(ctx) {
    const target = ctx.args.positionals[0]!;
    const sync = bool(ctx.args, "sync");
    if (sync && !(await stat(target).catch(() => null))?.isDirectory()) throw new UsageError("--sync needs a folder to push");
    const files = await collectFiles(target, { warn: (m) => ctx.warn(m) });
    if (files.length === 0) throw new UsageError(`nothing to push in ${target}`);
    const access = oneOf(ctx.args, ["none", "read", "write"] as const);
    const priv = bool(ctx.args, "private");
    if (priv && (access === "read" || access === "write")) throw new UsageError(`--private can't go with --${access}`);
    if (priv && str(ctx.args, "id")) throw new UsageError("--private only applies when creating an item (use `gunk share` to change one)");
    const client = await ctx.client();
    const idArg = str(ctx.args, "id");
    const total = files.reduce((n, f) => n + f.size, 0);
    const icon = iconFlag(str(ctx.args, "icon"));

    if (bool(ctx.args, "dry-run")) {
      const id = idArg ? itemRef(idArg) : null;
      const deletes = id && sync ? remoteOnly((await getItem(client, id)).files, files) : [];
      const uploads = files.map((f) => ({ path: f.path, size: f.size }));
      ctx.result({ dryRun: true, id, uploads, deletes, bytes: total }, () => [
        ...uploads.map((f) => `upload ${f.path}  (${bytes(f.size)})`),
        ...deletes.map((p) => `delete ${p}`),
        `Dry run: would ${id ? `update ${id}` : "create an item"}: upload ${uploads.length} file${uploads.length === 1 ? "" : "s"} (${bytes(total)})` +
          (sync ? `, delete ${deletes.length}` : "") +
          ".",
      ]);
      return;
    }

    let id: string;
    let created = false;
    if (idArg) {
      id = itemRef(idArg);
      const patch: Record<string, unknown> = { ...lifecycleInput(ctx) };
      const title = str(ctx.args, "title");
      if (title) patch.title = title;
      if (icon !== undefined) patch.icon = icon;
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
      Object.assign(input, await createAccessInput(ctx, client));
      const r = await client.json<ShareResponse>("POST", "/api/items", { json: input });
      id = r.item.id;
      created = true;
      // Items are created without an icon; it's set like any other change.
      if (icon) await client.json("PATCH", itemPath(id), { json: { icon } });
      ctx.progress(`Created ${id}`);
    }

    const concurrency = int(ctx.args, "concurrency") ?? CONCURRENCY;
    const uploaded = await uploadAll(
      client,
      id,
      files,
      (done, sent, f) => ctx.progress(`[${done}/${files.length}] ${bytes(sent)}/${bytes(total)}  ${f.path}`),
      Math.max(1, concurrency),
    );

    const deleted: string[] = [];
    if (sync) {
      for (const path of remoteOnly((await getItem(client, id)).files, files)) {
        await client.request("DELETE", itemPath(id, `/files/${filePath(path)}`));
        deleted.push(path);
      }
    }

    let item: OwnerItemMeta;
    const members = idArg ? await shareAccessInput(ctx, client) : {};
    if (idArg && (access || Object.keys(members).length)) {
      const share = { ...members, ...(access ? { linkAccess: access } : {}) };
      item = (await client.json<ShareResponse>("POST", itemPath(id, "/share"), { json: share })).item;
    } else item = (await getItem(client, id)).item;
    const urls = shareUrls(client.baseUrl, item);
    // A team token can't open an owner link: the upload stands, the line is left out.
    const open = await tryOpenCapability(client, id);

    const result = { id, created, item, files: uploaded, deleted, bytes: total, ownerUrl: open?.url ?? null, ownerUrlExpiresAt: open?.expiresAt ?? null, ...urls };
    ctx.result(result, () => [
      `${created ? "Created" : "Updated"} ${id}  ${item.title}: ${files.length} file${files.length === 1 ? "" : "s"}, ${bytes(total)}` +
        (deleted.length ? `, ${deleted.length} deleted` : "") +
        sharedWith(item),
      ...deleted.map((p) => `deleted ${p}`),
      ...(open ? [`open: ${open.url}  (owner link, expires ${new Date(open.expiresAt).toLocaleString()})`] : []),
      ...urlLines(urls),
      ...(urls.viewUrl ? [] : ["(not shared: `gunk share " + id + " --read` for a link)"]),
    ]);
  },
};

/** Remote paths with no local counterpart: what --sync deletes. */
export function remoteOnly(remote: { path: string }[], local: { path: string }[]): string[] {
  const have = new Set(local.map((f) => f.path));
  return remote.map((f) => f.path).filter((p) => !have.has(p));
}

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
