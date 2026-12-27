import type { ItemLinks, ItemMetaResponse, ItemsResponse, JsonObject, ShareResponse } from "@gunk/shared";
import { createInput, findTemplate, loadTemplate, TEMPLATES, type Template } from "@gunk/templates";
import { ACCESS_FLAGS, ACCESS_HELP, audience, createAccessInput, ownerLabel } from "../access";
import { bool, int, oneOf, str, strs, UsageError } from "../args";
import { itemPath, pointerPath } from "../client";
import { type Command, type Ctx, getItem, itemRef, tryOpenCapability } from "../context";
import { bytes, itemSummary, lifecycle, relTime, table } from "../format";
import { jsonArg, pointerArg, revFromEtag } from "../json-arg";
import { uploadFile } from "./push";

export const newItem: Command = {
  name: "new",
  usage:
    "[title] [--template <name>|list] [--body <md>|-] [--data <json>|-] [--slug s] [--tag t]... [--ttl 30d|--pin] [--read|--write]\n" +
    "       [--team <team>] [--team-access none|read|write] [--org-access none|read|write] [--private]",
  summary: "Create an item (a note, a JSON doc, a home for files, or an app from a template)",
  help:
    "--template <name> makes the template's app (its index.html and seed data); `--template list` (or `gunk templates`)\n" +
    "lists them. With a template, --data merges over its seed data's top level and --tag adds to its tags.\n" +
    ACCESS_HELP,
  flags: {
    ...ACCESS_FLAGS,
    private: { type: "boolean" },
    template: { type: "string" },
    body: { type: "string" },
    data: { type: "string" },
    slug: { type: "string" },
    tag: { type: "strings" },
    ttl: { type: "string" },
    pin: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
  },
  args: [0, 1],
  async run(ctx) {
    const templateArg = str(ctx.args, "template");
    if (templateArg !== undefined && templateArg.trim().toLowerCase() === "list") return listTemplates(ctx);
    const template = templateArg !== undefined ? await templateNamed(templateArg) : null;
    const bodyArg = str(ctx.args, "body");
    const dataArg = str(ctx.args, "data");
    if (bodyArg === "-" && dataArg === "-") throw new UsageError("only one of --body and --data can read stdin");
    const body = bodyArg === undefined ? undefined : bodyArg === "-" ? await ctx.readStdin() : bodyArg;
    const data = dataArg === undefined ? undefined : await jsonArg(dataArg, "--data", () => ctx.readStdin());
    if (template) return newFromTemplate(ctx, template, body, data);
    const input: Record<string, unknown> = { title: ctx.args.positionals[0] ?? "Untitled", ...lifecycleInput(ctx) };
    if (body !== undefined) input.body = body;
    if (data !== undefined) input.data = data;
    const slug = str(ctx.args, "slug");
    if (slug) input.slug = slug;
    const tags = strs(ctx.args, "tag");
    if (tags.length) input.tags = tags;
    const access = linkAccessFlag(ctx);
    if (access) input.linkAccess = access;

    const client = await ctx.client();
    Object.assign(input, await createAccessInput(ctx, client));
    const r = await client.json<ShareResponse>("POST", "/api/items", { json: input });
    ctx.result(r, () => [`Created ${r.item.id}  ${r.item.title}${sharedWith(r.item)}`, ...urlLines(r)]);
  },
};

export const fork: Command = {
  name: "fork",
  usage: "<item> [--title t] [--tag t]... [--ttl 30d|--pin] [--read|--write] [--team <team>] [--team-access …] [--org-access …]",
  summary: "Make your own copy of an item (its body, data and files) to change freely",
  help:
    'The fork is titled "<title> (fork)" unless --title, keeps the tags unless --tag, and starts private (only you) whatever\n' +
    "the original's sharing: --read/--write share it by link, --team files it in a team (members get --team-access,\n" +
    "default write), --org-access opens it to the org. History and comments stay with the original.",
  flags: {
    ...ACCESS_FLAGS,
    title: { type: "string" },
    tag: { type: "strings" },
    ttl: { type: "string" },
    pin: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
  },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const input: Record<string, unknown> = { ...lifecycleInput(ctx) };
    const title = str(ctx.args, "title");
    if (title !== undefined) input.title = title;
    const tags = strs(ctx.args, "tag");
    if (tags.length) input.tags = tags;
    const access = oneOf(ctx.args, ["read", "write"] as const);
    if (access) input.linkAccess = access;
    const client = await ctx.client();
    Object.assign(input, await createAccessInput(ctx, client, { defaultTeam: false }));
    const r = await client.json<ShareResponse>("POST", itemPath(item, "/fork"), { json: input });
    ctx.result(r, () => [`Forked ${item} as ${r.item.id}  ${r.item.title}${sharedWith(r.item)}`, ...urlLines(r)]);
  },
};

export const templates: Command = {
  name: "templates",
  usage: "",
  summary: "List the templates `gunk new --template <name>` makes",
  flags: {},
  args: [0, 0],
  async run(ctx) {
    listTemplates(ctx);
  },
};

function listTemplates(ctx: Ctx): void {
  const list = TEMPLATES.map((t) => ({ name: t.name, title: t.title, description: t.description }));
  ctx.result({ templates: list }, () => [table(list.map((t) => [t.name, t.description]), ["NAME", "DESCRIPTION"]), "", "gunk new --template <name> [title]"]);
}

async function templateNamed(name: string): Promise<Template> {
  if (!findTemplate(name)) {
    throw new UsageError(`no template called "${name}"; there's ${TEMPLATES.map((t) => t.name).join(", ")} (gunk templates)`);
  }
  return loadTemplate(name);
}

/** `gunk new --template`: the item with the template's seed data, then its files, then an owner link to open it. */
async function newFromTemplate(ctx: Ctx, t: Template, body: string | undefined, data: unknown): Promise<void> {
  if (data !== undefined && (data === null || typeof data !== "object" || Array.isArray(data))) {
    throw new UsageError("with --template, --data must be a JSON object (it merges over the template's data)");
  }
  const input: Record<string, unknown> = {
    ...createInput(t, {
      ...(ctx.args.positionals[0] !== undefined ? { title: ctx.args.positionals[0] } : {}),
      tags: strs(ctx.args, "tag"),
      ...(body !== undefined ? { body } : {}),
      ...(data !== undefined ? { data: data as JsonObject } : {}),
    }),
    ...lifecycleInput(ctx),
  };
  const slug = str(ctx.args, "slug");
  if (slug) input.slug = slug;
  const access = linkAccessFlag(ctx);
  if (access) input.linkAccess = access;

  const client = await ctx.client();
  Object.assign(input, await createAccessInput(ctx, client));
  const r = await client.json<ShareResponse>("POST", "/api/items", { json: input });
  const id = r.item.id;
  try {
    for (const f of t.files) await uploadFile(client, id, f.path, new Blob([f.content], { type: f.contentType }));
  } catch (e) {
    // A half-made app is worse than none.
    await client.request("DELETE", itemPath(id)).catch(() => {});
    throw e;
  }
  // A team token can't open an owner link: the app stands, the line is left out.
  const open = await tryOpenCapability(client, id);
  const result = { ...r, template: t.name, files: t.files.map((f) => f.path), ownerUrl: open?.url ?? null, ownerUrlExpiresAt: open?.expiresAt ?? null };
  ctx.result(result, () => [
    `Created ${id}  ${r.item.title} (from the ${t.name} template)${sharedWith(r.item)}`,
    ...(open ? [`open: ${open.url}  (owner link, expires ${new Date(open.expiresAt).toLocaleString()})`] : []),
    ...urlLines(r),
    ...linkHint(id, r.item, r, "--write", "links others can use"),
  ]);
}

/** --read / --write (link access) for new; --private rules both out. */
function linkAccessFlag(ctx: Ctx): "read" | "write" | undefined {
  const access = oneOf(ctx.args, ["read", "write"] as const);
  if (access && bool(ctx.args, "private")) throw new UsageError(`--private can't go with --${access}`);
  return access;
}

/** "  (team:write org:read)", or "  (private)". */
export function sharedWith(m: Parameters<typeof audience>[0]): string {
  const a = audience(m);
  return a === "private" ? "  (private)" : `  (${a})`;
}

/** --ttl / --pin, shared by new, push and import. */
export function lifecycleInput(ctx: Ctx): { ttl?: string; pinned?: true } {
  const ttl = str(ctx.args, "ttl");
  const pin = bool(ctx.args, "pin");
  if (ttl && pin) throw new UsageError("use --ttl or --pin, not both");
  return pin ? { pinned: true } : ttl ? { ttl } : {};
}

/**
 * The line under an item without link URLs: how to share it, or, when it is
 * shared by link but these credentials don't manage it, that it is.
 */
export function linkHint(id: string, item: { linkAccess: string }, urls: { viewUrl: string | null }, flag: "--read" | "--write", what: string): string[] {
  if (urls.viewUrl) return [];
  if (item.linkAccess !== "none") return [`(shared by link; only those who manage its sharing see the links)`];
  return [`(not shared: \`gunk share ${id} ${flag}\` for ${what})`];
}

export function urlLines(r: { viewUrl: string | null; editUrl: string | null }): string[] {
  const lines: string[] = [];
  if (r.viewUrl) lines.push(`view: ${r.viewUrl}`);
  if (r.editUrl) lines.push(`edit: ${r.editUrl}`);
  return lines;
}

export const links = linkCommand("outgoing");
export const backlinks = linkCommand("backlinks");

function linkCommand(direction: "outgoing" | "backlinks"): Command {
  const cursorKey = `${direction}Cursor` as const;
  return {
    name: direction === "outgoing" ? "links" : "backlinks",
    usage: "<item> [--limit n] [--cursor c]",
    summary: direction === "outgoing" ? "List items this item references" : "List items that reference this item",
    help: "Checks 1–20 candidates per page (default 10). Follow the cursor even on an empty page.",
    flags: { limit: { type: "string" }, cursor: { type: "string" } },
    args: [1, 1],
    async run(ctx) {
      const item = itemRef(ctx.args.positionals[0]!);
      const limit = int(ctx.args, "limit");
      if (limit !== undefined && (limit < 1 || limit > 20)) throw new UsageError("--limit must be 1–20");
      const client = await ctx.client();
      const page = await client.json<ItemLinks>("GET", itemPath(item, "/links"), {
        query: { limit, [cursorKey]: str(ctx.args, "cursor") },
      });
      const items = page[direction];
      const cursor = page[cursorKey] ?? null;
      ctx.result({ items, cursor }, () => {
        const out = items.length ? table(items.map(i => [i.id, i.title, relTime(i.updatedAt)]), ["ID", "TITLE", "UPDATED"])
          : "No items on this page.";
        return cursor ? `${out}\n(more: --cursor ${cursor})` : out;
      });
    },
  };
}

export const ls: Command = {
  name: "ls",
  usage: "[--mine|--org|--all|--scope <scope>] [--team <team>] [--q <text>] [--tag t] [--pinned|--unpinned] [--access none|read|write] [--limit n] [--cursor c]",
  summary: "List items, newest first",
  help:
    "By default lists everything you can open. --mine: what you own; --team <team>: that team's items; --org: items open\n" +
    "to the whole org; --all (admins): every item. --scope visible|mine|team|org|all says the same. --access filters on link access.",
  flags: {
    scope: { type: "string" },
    mine: { type: "boolean" },
    org: { type: "boolean" },
    all: { type: "boolean" },
    team: { type: "string" },
    q: { type: "string" },
    tag: { type: "string" },
    pinned: { type: "boolean" },
    unpinned: { type: "boolean" },
    access: { type: "string" },
    limit: { type: "string" },
    cursor: { type: "string" },
  },
  args: [0, 0],
  async run(ctx) {
    const pinned = oneOf(ctx.args, ["pinned", "unpinned"] as const);
    const scope = listScope(ctx);
    const client = await ctx.client();
    const r = await client.json<ItemsResponse>("GET", "/api/items", {
      query: {
        scope,
        team: str(ctx.args, "team"),
        q: str(ctx.args, "q"),
        tag: str(ctx.args, "tag"),
        pinned: pinned ? pinned === "pinned" : undefined,
        linkAccess: str(ctx.args, "access"),
        limit: int(ctx.args, "limit"),
        cursor: str(ctx.args, "cursor"),
      },
    });
    ctx.result(r, () => {
      if (r.items.length === 0) return "No items.";
      const rows = r.items.map((i) => [
        i.id,
        i.slug ?? "",
        i.title,
        ownerLabel(i),
        i.teamSlug ?? i.teamId ?? "",
        audience(i),
        lifecycle(i),
        i.fileCount ? `${i.fileCount} files, ${bytes(i.totalBytes)}` : "",
        relTime(i.updatedAt),
      ]);
      const out = table(rows, ["ID", "SLUG", "TITLE", "OWNER", "TEAM", "SHARED", "LIFETIME", "FILES", "UPDATED"]);
      return r.cursor ? `${out}\n(more: --cursor ${r.cursor})` : out;
    });
  },
};

const SCOPES = ["visible", "mine", "team", "org", "all"] as const;

/** --scope, or one of its shorthands --mine, --org, --all. */
export function listScope(ctx: Ctx): (typeof SCOPES)[number] | undefined {
  const short = oneOf(ctx.args, ["mine", "org", "all"] as const);
  const scope = str(ctx.args, "scope");
  if (short && scope !== undefined) throw new UsageError(`use --scope or --${short}, not both`);
  if (scope !== undefined && !(SCOPES as readonly string[]).includes(scope)) throw new UsageError(`--scope must be one of ${SCOPES.join(", ")}`);
  return (short ?? scope) as (typeof SCOPES)[number] | undefined;
}

export const get: Command = {
  name: "get",
  usage: "<item> [/json/pointer] [--body]",
  summary: "Show an item; with a pointer, its data there; with --body, the Markdown body",
  help:
    "With a pointer, prints the value (with --json: { path, dataRev, value }).\n" +
    "With --body, prints the Markdown (with --json: { body, textRev }).",
  flags: { body: { type: "boolean" } },
  args: [1, 2],
  async run(ctx) {
    const [rawItem, rawPtr] = ctx.args.positionals as [string, string | undefined];
    const item = itemRef(rawItem);
    const client = await ctx.client();
    if (bool(ctx.args, "body")) {
      if (rawPtr !== undefined) throw new UsageError("use either a pointer or --body");
      const res = await client.request("GET", itemPath(item, "/text"));
      const body = await res.text();
      const textRev = revFromEtag(res.headers.get("etag"));
      ctx.result({ body, textRev }, () => body, { raw: true });
      return;
    }
    if (rawPtr !== undefined) {
      const path = pointerArg(rawPtr);
      const res = await client.request("GET", itemPath(item, `/data${pointerPath(path)}`));
      const value: unknown = await res.json();
      const dataRev = revFromEtag(res.headers.get("etag"));
      ctx.result({ path, dataRev, value }, () => JSON.stringify(value, null, 2));
      return;
    }
    const snap = await getItem(client, item, { body: true, data: true });
    ctx.result(snap, () => {
      const lines = itemSummary(snap.item);
      if (snap.files.length) {
        lines.push("", table(snap.files.map((f) => [f.path, bytes(f.size), f.contentType.split(";")[0]!])));
      }
      const data = JSON.stringify(snap.data ?? {}, null, 2);
      if (data !== "{}") lines.push("", "data:", clip(data, 40));
      if (snap.body) lines.push("", "body:", clip(snap.body, 40));
      return lines;
    });
  },
};

function clip(s: string, maxLines: number): string {
  const lines = s.split("\n");
  if (lines.length <= maxLines) return s;
  return [...lines.slice(0, maxLines), `… (${lines.length - maxLines} more lines)`].join("\n");
}

export const rm: Command = {
  name: "rm",
  usage: "<item>",
  summary: "Delete an item (its links stop working at once)",
  flags: {},
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const client = await ctx.client();
    const r = await client.json<{ deletingAt: string }>("DELETE", itemPath(item));
    ctx.result({ id: item, ...r }, () => `Deleted ${item}.`);
  },
};

export const pin: Command = {
  name: "pin",
  usage: "<item> [--unpin [--ttl 30d]]",
  summary: "Pin an item (keep it forever), or unpin it with an optional TTL",
  flags: { unpin: { type: "boolean" }, ttl: { type: "string" } },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const unpin = bool(ctx.args, "unpin");
    const ttl = str(ctx.args, "ttl");
    if (ttl && !unpin) throw new UsageError("--ttl goes with --unpin (a pinned item never expires)");
    const patch: Record<string, unknown> = { pinned: !unpin };
    if (ttl) patch.ttl = ttl;
    const client = await ctx.client();
    const r = await client.json<ItemMetaResponse>("PATCH", itemPath(item), { json: patch });
    ctx.result(r, () => `${r.item.title}: ${lifecycle(r.item)}.`);
  },
};
