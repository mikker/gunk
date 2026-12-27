// The MCP tools (PLAN §5.4). Each one is a thin translation onto the
// control API: it builds an /api request with the caller's own bearer token and
// dispatches it in-process to handleApi, so auth, scopes, validation and
// conflicts are decided in exactly one place. Results are concise JSON text;
// API errors become MCP tool errors (`isError: true`) carrying the API's error
// code and message, plus a hint where the agent has an obvious next step.
//
// No delete or restore tools: those stay with the CLI and the dashboard.

import {
  type ApiRoute,
  type Attribution,
  type CommentsResponse,
  type CommentThread,
  type ErrorBody,
  type ErrorCode,
  type FileEntry,
  type HttpMethod,
  type ListRow,
  isErrorBody,
  normalizeFilePath,
  type OwnerItemMeta,
  type TokenScope,
  GunkError,
} from "@gunk/shared";
import { KIT_GUIDE } from "@gunk/kit";
import { handleApi } from "./api";
import { HARNESS_HEADER, THREAD_HEADER } from "./auth";
import { type Ctx, makeCtx } from "./context";

// ---------------------------------------------------------------------------
// Definitions

/** A JSON Schema (2020-12) object, as sent in `tools/list`. */
type Schema = Record<string, unknown>;

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  /** Needs a read-write token. Hidden from `ro` tokens in tools/list. */
  write: boolean;
  /** MCP tool annotations (hints for clients). */
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
};

/** Server-level guidance, sent as `instructions` in initialize and server/discover. */
export const INSTRUCTIONS = `Gunk keeps items. An item has a title, a Markdown body, a JSON "data" document, and optional files (an index.html makes it a small web app). Humans may be editing an item's body live while you work on it.

- Address an item by its ID (32 characters, returned by item_create and item_list; stable) or by its slug (an optional short name such as "weekly-notes" that the owner may rename). Once you have an ID, prefer it.
- Markdown references: [Notes](gunk:ID) for an inline link, ![Notes](gunk:ID#preview) for a preview card, ![Notes](gunk:ID#embed) for a live read-only document, ![Board](gunk:ID#app) for an app with index.html. Substitute the full 32-character item ID, never a slug, capability or share token. References grant no access. Use item_links for direct neighbors.
- Every write bumps a revision: textRev for the body, dataRev for data. ifRev makes a write conditional on the revision you read, in exactly two places: item_update_data (any op; it's the dataRev) and a whole-body replacement { body, ifRev } in item_update_text (the textRev, required there). A { oldText, newText } patch takes no ifRev: it already fails unless oldText occurs exactly once. A conflict error means the item changed since you read it: re-read it with item_get and retry.
- Edit a body with targeted { oldText, newText } patches (item_update_text). Don't replace the whole body unless you must: it can erase a human's concurrent edits.
- In data, address values with RFC 6901 JSON pointers ("/todos/t1/done"; "" is the whole document). Keep collections as objects keyed by your own IDs, not arrays: array indices shift.
- Humans comment on words in a body. Read open threads with comment_list; reply or start one with comment_add (quote the exact text), and resolve what you've addressed with comment_resolve.
- Results carry URLs (url, viewUrl, editUrl). They are for the human: show them in your reply. Don't fetch them yourself.`;

const ITEM = {
  type: "string",
  description:
    'The item: its ID (32 characters, e.g. "01JDQ6Z5X8K2M3N4P5Q6R7S8T9Ab3_-Z", from item_create or item_list) or its slug (e.g. "weekly-notes").',
} as const;

const LINK_ACCESS = {
  type: "string",
  enum: ["none", "read", "write"],
} as const;

const MEMBER_ACCESS = {
  type: "string",
  enum: ["none", "read", "write"],
} as const;

const TEAM = {
  type: "string",
  description: 'A team\'s slug (e.g. "design") or ID. You must be a member of it.',
} as const;

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const TOOLS: readonly ToolDef[] = [
  {
    name: "item_create",
    title: "Create an item",
    description: `Create a new item: a Markdown body and/or a JSON data document, with a title. Returns the new item's id (use it in later calls) and url, its page in the owner's dashboard. Give the url to the human.

Items are private by default: only you (and admins) can open them. Inside the org, give access with team (file it in a team; its members can edit by default, see teamAccess) and orgAccess (everyone in the org). Outside it, set linkAccess "read" to get a viewUrl anyone can open, or "write" to also get an editUrl that lets anyone edit an app. A document's links both open it read-only (people edit documents in the dashboard), so share a document with "read". Share by link only when the human wants a public link. A team token always creates items owned by its team.

Making an HTML app? Call ui_guide first, unless you were told how it should look.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title (at most 200 chars). Default: Untitled." },
        body: { type: "string", description: "The Markdown body." },
        data: { description: "The JSON data document: any JSON value, usually an object." },
        slug: {
          type: "string",
          description: "Optional unique short name (1-64 chars of a-z, 0-9 and -). Fails with a conflict if it's taken.",
        },
        tags: { type: "array", items: { type: "string" }, description: "Tags, for filtering in item_list." },
        linkAccess: { ...LINK_ACCESS, description: 'Who can open it by link. Default "none" (owner only).' },
        team: { ...TEAM, description: `${TEAM.description} The item is filed in that team.` },
        teamAccess: { ...MEMBER_ACCESS, description: 'What the team\'s members get. Default "write" with a team.' },
        orgAccess: { ...MEMBER_ACCESS, description: 'What everyone in the org gets. Default: the org\'s setting (usually "none").' },
        pinned: { type: "boolean", description: "Pin it (pinned items can't have a ttl)." },
        ttl: { type: "string", description: 'Delete it automatically after this long: "30m", "2h", "7d", "4w" (at most 365d).' },
      },
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "item_fork",
    title: "Fork an item",
    description: `Make your own copy of an item you can read: its body, data, files, title (with " (fork)"), icon and tags. Change the copy freely; the original stays as it is. Returns the new item's id and url, like item_create.

The fork is yours and private, whatever the original's sharing; give access with the same fields as item_create. Its forkedFrom is the original's id. History and comments aren't copied.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        title: { type: "string", description: 'Title (at most 200 chars). Default: the original\'s, with " (fork)".' },
        tags: { type: "array", items: { type: "string" }, description: "Tags. Default: the original's." },
        linkAccess: { ...LINK_ACCESS, description: 'Who can open the fork by link. Default "none" (you only).' },
        team: { ...TEAM, description: `${TEAM.description} The fork is filed in that team.` },
        teamAccess: { ...MEMBER_ACCESS, description: 'What the team\'s members get. Default "write" with a team.' },
        orgAccess: { ...MEMBER_ACCESS, description: 'What everyone in the org gets. Default "none".' },
        pinned: { type: "boolean", description: "Pin it (pinned items can't have a ttl)." },
        ttl: { type: "string", description: 'Delete it automatically after this long: "30m", "2h", "7d", "4w" (at most 365d).' },
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "item_get",
    title: "Read an item",
    description: `Read an item: its title, tags, sharing, revisions (textRev, dataRev), file list, body and data.

With a pointer, returns only that part of data (e.g. "/todos/t1") and its dataRev, and skips the body unless you ask for it. Use the revisions it returns as ifRev for conditional writes.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        pointer: {
          type: "string",
          description: 'An RFC 6901 JSON pointer into data, starting with "/" ("/a/b"; escape "/" in keys as ~1 and "~" as ~0).',
        },
        body: { type: "boolean", description: "Include the Markdown body. Default: true, or false when a pointer is given." },
        data: { type: "boolean", description: "Include the data document (without a pointer). Default: true." },
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: false,
    annotations: READ,
  },
  {
    name: "item_links",
    title: "List references and backlinks",
    description: `Return one page of readable summaries: outgoing (items this item references) and backlinks (items referencing it). No recursive expansion. Recent edits may take a few seconds to appear.

Pass outgoingCursor and/or backlinksCursor from the result to continue only those directions, even after an empty page. Stop each direction when its cursor is absent. Use item_get to read a selected item.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        limit: { type: "integer", minimum: 1, maximum: 20, default: 10, description: "Candidates per direction." },
        outgoingCursor: { type: "string" },
        backlinksCursor: { type: "string" },
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: false,
    annotations: READ,
  },
  {
    name: "item_list",
    title: "List items",
    description:
      "List items you can open, most recently updated first. Each row has the item's id, slug, title, tags, owner, team, access and url (for the human). Pass the returned cursor to get the next page; a null cursor means there are no more.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Search title, slug and tags (substring match)." },
        tag: { type: "string", description: "Only items with this tag." },
        linkAccess: { ...LINK_ACCESS, description: "Only items shared this way." },
        pinned: { type: "boolean", description: "Only pinned (true) or unpinned (false) items." },
        scope: {
          type: "string",
          enum: ["visible", "mine", "team", "org", "all"],
          description: 'Which items: "visible" (default) everything you can open, "mine" what you own, "team" your teams\' items, "org" items shared with the whole org, "all" every item (admins only).',
        },
        team: { ...TEAM, description: "Only this team's items." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size. Default 50." },
        cursor: { type: "string", description: "The cursor from the previous page." },
      },
      additionalProperties: false,
    },
    write: false,
    annotations: READ,
  },
  {
    name: "item_update_data",
    title: "Update an item's data",
    description: `Change an item's JSON data at a JSON pointer, with one op:
- "merge": RFC 7396 merge-patch of value into the object at path (null deletes a key). The usual way to update fields.
- "set": replace the value at path. Replacing an object or the whole document ("") needs ifRev, so you don't erase changes you haven't seen.
- "push": append value to the array at path; returns its index.
- "del": remove the value at path.
Missing intermediate objects are created. Writing beneath a string, number or array index that doesn't exist is a conflict.

ifRev makes the write conditional on the dataRev you last read; on a conflict, re-read with item_get and retry. Returns the new dataRev.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        op: { type: "string", enum: ["set", "merge", "del", "push"] },
        path: {
          type: "string",
          description: 'RFC 6901 JSON pointer: "" for the whole document, "/todos/t1" for a key. Default "".',
        },
        value: { description: "The JSON value (for set, merge and push)." },
        ifRev: { type: "integer", minimum: 0, description: "Only write if data is still at this dataRev." },
      },
      required: ["item", "op"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "item_update_text",
    title: "Edit an item's body",
    description: `Edit an item's Markdown body. Humans may be editing it at the same time, so prefer a targeted patch:
- { oldText, newText } (preferred): replaces oldText with newText. oldText must occur exactly once in the current body; include enough surrounding text to make it unique. To append, use the last line as oldText and repeat it at the start of newText. Takes no ifRev.
- { body, ifRev }: replaces the whole body. Only when you must rewrite everything; ifRev (the textRev you read) is required, and the write fails if anyone changed the body since.

On a conflict, re-read the body with item_get and retry with a patch. Returns the new textRev.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        oldText: { type: "string", description: "Exact text to replace; must occur exactly once." },
        newText: { type: "string", description: "Replacement text (empty string deletes oldText)." },
        body: { type: "string", description: "A whole new body. Needs ifRev." },
        ifRev: { type: "integer", minimum: 0, description: "The textRev you read. Required with body; not allowed with a patch." },
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "item_put_file",
    title: "Upload a file to an item",
    description: `Write a file into an item, creating or overwriting it. Give the content as UTF-8 text, or as base64 for binary files. Paths are relative, like "index.html" or "img/logo.png" (no leading "/" and no ".."). The top-level names _data, _text, _ws, _yjs, _meta, _manifest and _icon are reserved.

An item with an index.html is a small web app. Its page can read and write the item's data and body with relative URLs ("./_data", "./_text") or the SDK at /_sdk.js. Load /_sdk.js in every page: the page is sandboxed, and without it localStorage throws (persist with gunk.data). Building one? Call ui_guide first, unless you were told how it should look. The human opens it from the item's dashboard page (url), or through viewUrl once it's shared with item_share.

The content type comes from the file extension; contentType is used only when the extension is unknown. For large files (over a few MB), use the CLI instead.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        path: { type: "string", description: 'File path within the item, e.g. "index.html".' },
        text: { type: "string", description: "The content, as UTF-8 text." },
        base64: { type: "string", description: "The content, base64-encoded (for binary files)." },
        contentType: { type: "string", description: 'MIME type, used when the extension is unknown, e.g. "application/x-ndjson".' },
      },
      required: ["item", "path"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "item_share",
    title: "Share an item",
    description: `Change who can open an item. Only its owner (or a team owner, for team items) can; a team token can set linkAccess and rotate on items its team owns. Absent fields stay as they are.
Inside the org:
- team: file it in a team you belong to; teamAccess: what that team's members get ("none", "read", "write").
- orgAccess: what everyone in the org gets.
By link, for people outside:
- linkAccess "none": links stop working; "read": anyone with viewUrl can view it; "write": anyone with editUrl can also edit it (an app; a document's editUrl opens it read-only too).
- rotate ("view", "edit" or "both") replaces a link with a new one, so the old link stops working.

Returns the item's access and viewUrl and editUrl (null while inactive). They are for the human: show them. Only make an item public when the human asked for it.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        linkAccess: LINK_ACCESS,
        rotate: { type: "string", enum: ["view", "edit", "both"], description: "Replace these links with new ones." },
        team: TEAM,
        teamAccess: MEMBER_ACCESS,
        orgAccess: MEMBER_ACCESS,
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "comment_list",
    title: "List comments on an item",
    description: `List the comment threads on an item's body: what each is about (quote, and range: its character offsets in the body now, or null when that text was deleted), its comments oldest first with their authors, and whether it's resolved. Open threads only unless resolved is true. Use a thread's id to reply (comment_add) or resolve it (comment_resolve).`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        resolved: { type: "boolean", description: "Include resolved threads. Default false." },
      },
      required: ["item"],
      additionalProperties: false,
    },
    write: false,
    annotations: READ,
  },
  {
    name: "comment_add",
    title: "Comment on an item's text",
    description: `Comment on text in an item's body, as humans do by selecting words: give quote (text copied exactly from the body; the comment anchors to its first occurrence, so make it long enough to be unique) and your comment. Or reply to an existing thread: give thread (its id from comment_list) instead of quote. Your comment shows with your name and harness, live for anyone viewing the item. Returns the thread.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        text: { type: "string", description: "The comment (Markdown is shown as plain text), at most 4000 characters." },
        quote: { type: "string", description: "Text in the body to comment on, copied exactly." },
        thread: { type: "string", description: "A thread's id, to reply to it instead." },
      },
      required: ["item", "text"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "comment_resolve",
    title: "Resolve a comment thread",
    description: `Mark a comment thread resolved (it collapses out of view), or open it again with resolved: false. You may resolve threads you started; resolving others' needs edit access to the item.`,
    inputSchema: {
      type: "object",
      properties: {
        item: ITEM,
        thread: { type: "string", description: "The thread's id, from comment_list." },
        resolved: { type: "boolean", description: "Default true; false reopens it." },
      },
      required: ["item", "thread"],
      additionalProperties: false,
    },
    write: true,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ui_guide",
    title: "How a Gunk app should look",
    description: `Return Gunk's UI guide (Markdown): how to build an HTML app's UI with Gunk's kit, a stylesheet at /_kit.css that styles plain HTML and adds a few classes, so the app looks like Gunk (quiet, light and dark, sized for phones). Call it before you write an app's index.html, unless the human told you how it should look. It's the same for every item; read it once per task.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    write: false,
    annotations: READ,
  },
];

/** The tools a token of this scope can use, as `tools/list` returns them. */
export function listTools(scope: TokenScope): object[] {
  return TOOLS.filter((t) => scope !== "ro" || !t.write).map(({ write: _write, ...t }) => t);
}

// ---------------------------------------------------------------------------
// Calling

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: true };

/** Runs a tool. Every failure the agent could act on comes back as a tool error, never a throw. */
export async function callTool(c: Ctx, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  // The guide is Markdown for the model to read, not a JSON result.
  if (name === "ui_guide") return { content: [{ type: "text", text: KIT_GUIDE }] };
  try {
    return ok(await runTool(c, name, args));
  } catch (e) {
    if (e instanceof GunkError) return toolError(name, args, e.toBody());
    console.error("mcp tool failed", name, e);
    return toolError(name, args, { error: { code: "internal", message: "internal error" } });
  }
}

export function isTool(name: string): boolean {
  return TOOLS.some((t) => t.name === name);
}

const DATA_METHODS = new Map<string, HttpMethod>([
  ["set", "PUT"],
  ["merge", "PATCH"],
  ["push", "POST"],
  ["del", "DELETE"],
]);

async function runTool(c: Ctx, name: string, a: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "item_create": {
      const body = pick(a, ["title", "body", "data", "slug", "tags", "linkAccess", "team", "teamAccess", "orgAccess", "pinned", "ttl"]);
      const r = (await api(c, { name: "items.create" }, "POST", { json: body })) as {
        item: OwnerItemMeta;
        viewUrl: string | null;
        editUrl: string | null;
      };
      return { ...summary(c, r.item), viewUrl: r.viewUrl, editUrl: r.editUrl };
    }

    case "item_fork": {
      const item = str(a, "item", true);
      const body = pick(a, ["title", "tags", "linkAccess", "team", "teamAccess", "orgAccess", "pinned", "ttl"]);
      const r = (await api(c, { name: "item.fork", item }, "POST", { json: body })) as {
        item: OwnerItemMeta;
        viewUrl: string | null;
        editUrl: string | null;
      };
      return { ...summary(c, r.item), forkedFrom: r.item.forkedFrom, viewUrl: r.viewUrl, editUrl: r.editUrl };
    }

    case "item_get": {
      const item = str(a, "item", true);
      const pointer = str(a, "pointer");
      if (pointer === undefined) {
        const withBody = bool(a, "body") ?? true;
        const withData = bool(a, "data") ?? true;
        const r = (await api(c, { name: "item.get", item }, "GET", {
          query: { body: withBody ? "1" : "0", data: withData ? "1" : "0" },
        })) as { item: OwnerItemMeta; files: FileEntry[]; body?: string; data?: unknown };
        return {
          ...summary(c, r.item),
          files: r.files.map((f) => ({ path: f.path, contentType: f.contentType, size: f.size })),
          ...(withBody ? { body: r.body } : {}),
          ...(withData ? { data: r.data } : {}),
        };
      }
      const d = await apiRaw(c, { name: "item.data", item, pointer }, "GET");
      const out: Record<string, unknown> = { item, pointer, value: d.body, dataRev: etagRev(d.headers) };
      if (bool(a, "body") === true) {
        const t = await apiRaw(c, { name: "item.text", item }, "GET");
        out.body = t.body;
        out.textRev = etagRev(t.headers);
      }
      return out;
    }

    case "item_links": {
      const item = str(a, "item", true);
      const query: Record<string, string> = {};
      for (const key of ["outgoingCursor", "backlinksCursor"]) {
        const cursor = str(a, key);
        if (cursor !== undefined) query[key] = cursor;
      }
      const limit = int(a, "limit");
      if (limit !== undefined) query.limit = String(limit);
      return api(c, { name: "item.links", item }, "GET", { query });
    }

    case "item_list": {
      const query: Record<string, string> = {};
      for (const k of ["q", "tag", "linkAccess", "scope", "team", "cursor"] as const) {
        const v = str(a, k);
        if (v !== undefined) query[k] = v;
      }
      const pinned = bool(a, "pinned");
      if (pinned !== undefined) query.pinned = String(pinned);
      const limit = int(a, "limit");
      if (limit !== undefined) query.limit = String(limit);
      const r = (await api(c, { name: "items.list" }, "GET", { query })) as { items: ListRow[]; cursor: string | null };
      return {
        items: r.items.map((i) => ({
          id: i.id,
          slug: i.slug,
          title: i.title,
          tags: i.tags,
          owner: i.ownerName,
          team: i.teamSlug,
          teamAccess: i.teamAccess,
          orgAccess: i.orgAccess,
          linkAccess: i.linkAccess,
          pinned: i.pinned,
          expiresAt: i.expiresAt,
          hasIndexHtml: i.hasIndexHtml,
          fileCount: i.fileCount,
          updatedAt: i.updatedAt,
          url: dashboardUrl(c, i.id),
        })),
        cursor: r.cursor,
      };
    }

    case "item_update_data": {
      const item = str(a, "item", true);
      const op = str(a, "op", true);
      const pointer = str(a, "path") ?? "";
      const ifRev = int(a, "ifRev");
      const headers: Record<string, string> = ifRev === undefined ? {} : { "If-Match": `"d${ifRev}"` };
      const route: ApiRoute = { name: "item.data", item, pointer };
      const method = DATA_METHODS.get(op);
      if (!method) throw new GunkError("bad_request", `unknown op ${JSON.stringify(op)}: use "set", "merge", "del" or "push"`);
      if (op === "del") return api(c, route, method, { headers });
      if (!("value" in a) || a.value === undefined) throw new GunkError("bad_request", `op "${op}" needs a value`);
      return api(c, route, method, { headers, json: op === "push" ? { value: a.value } : a.value });
    }

    case "item_update_text": {
      const item = str(a, "item", true);
      const oldText = str(a, "oldText");
      const newText = str(a, "newText");
      const body = str(a, "body");
      const ifRev = int(a, "ifRev");
      if (body !== undefined) {
        if (oldText !== undefined || newText !== undefined) {
          throw new GunkError("bad_request", "give either { oldText, newText } or { body, ifRev }, not both");
        }
        if (ifRev === undefined) {
          throw new GunkError(
            "precondition_required",
            "replacing the whole body needs ifRev: the textRev you read with item_get. Prefer a targeted { oldText, newText } patch",
          );
        }
        return api(c, { name: "item.text", item }, "PUT", {
          headers: { "If-Match": `"t${ifRev}"` },
          raw: new TextEncoder().encode(body),
          contentType: "text/markdown; charset=utf-8",
        });
      }
      if (oldText === undefined || newText === undefined) {
        throw new GunkError("bad_request", "give { oldText, newText } (preferred) or { body, ifRev }");
      }
      if (ifRev !== undefined) {
        throw new GunkError(
          "bad_request",
          "ifRev applies only to a whole-body { body, ifRev } replacement. Drop it: an { oldText, newText } patch already fails unless oldText occurs exactly once",
        );
      }
      return api(c, { name: "item.text_patch", item }, "POST", { json: { oldText, newText } });
    }

    case "item_put_file": {
      const item = str(a, "item", true);
      const p = normalizeFilePath(str(a, "path", true));
      if (!p.ok) throw new GunkError("bad_request", `bad path: ${p.reason}`);
      const text = str(a, "text");
      const b64 = str(a, "base64");
      if ((text === undefined) === (b64 === undefined)) throw new GunkError("bad_request", "give exactly one of text or base64");
      const bytes = text !== undefined ? new TextEncoder().encode(text) : decodeBase64(b64!);
      const contentType = str(a, "contentType");
      const r = (await api(c, { name: "item.file", item, path: p.path }, "PUT", {
        raw: bytes,
        ...(contentType ? { contentType } : {}),
      })) as { file: FileEntry; summary: { fileCount: number; totalBytes: number; hasIndexHtml: boolean } };
      return { path: r.file.path, contentType: r.file.contentType, size: r.file.size, ...r.summary };
    }

    case "item_share": {
      const item = str(a, "item", true);
      const r = (await api(c, { name: "item.share", item }, "POST", {
        json: pick(a, ["linkAccess", "rotate", "team", "teamAccess", "orgAccess"]),
      })) as {
        item: OwnerItemMeta;
        viewUrl: string | null;
        editUrl: string | null;
      };
      const m = r.item;
      return {
        id: m.id,
        teamId: m.teamId,
        teamAccess: m.teamAccess,
        orgAccess: m.orgAccess,
        linkAccess: m.linkAccess,
        viewUrl: r.viewUrl,
        editUrl: r.editUrl,
        url: dashboardUrl(c, m.id),
      };
    }

    case "comment_list": {
      const item = str(a, "item", true);
      const r = (await api(c, { name: "item.comments", item }, "GET")) as CommentsResponse;
      const all = bool(a, "resolved") === true;
      return { threads: r.threads.filter((t) => all || !t.resolved).map(threadSummary) };
    }

    case "comment_add": {
      const item = str(a, "item", true);
      const text = str(a, "text", true);
      const thread = str(a, "thread");
      const quote = str(a, "quote");
      if ((thread === undefined) === (quote === undefined)) throw new GunkError("bad_request", "give quote (to start a thread) or thread (to reply), not both");
      const r = thread
        ? await api(c, { name: "item.comment", item, thread }, "PATCH", { json: { reply: text } })
        : await api(c, { name: "item.comments", item }, "POST", { json: { text, quote } });
      return threadSummary(r as CommentThread);
    }

    case "comment_resolve": {
      const item = str(a, "item", true);
      const thread = str(a, "thread", true);
      const r = await api(c, { name: "item.comment", item, thread }, "PATCH", { json: { resolved: bool(a, "resolved") ?? true } });
      return threadSummary(r as CommentThread);
    }
  }
  throw new GunkError("not_found", `no tool named ${name}`);
}

/** A thread as agents read it: who wrote what, without anchors. */
function threadSummary(t: CommentThread) {
  const who = (by: Attribution) => ({ actor: by.actor, ...(by.name ? { name: by.name } : {}), ...(by.harness ? { harness: by.harness } : {}) });
  return {
    id: t.id,
    quote: t.quote,
    range: t.range,
    resolved: t.resolved ? { by: who(t.resolved.by), at: t.resolved.at } : null,
    comments: t.comments.map((m) => ({ id: m.id, by: who(m.by), text: m.text, createdAt: m.createdAt, ...(m.editedAt ? { editedAt: m.editedAt } : {}) })),
  };
}

function summary(c: Ctx, m: OwnerItemMeta) {
  return {
    id: m.id,
    slug: m.slug,
    title: m.title,
    tags: m.tags,
    ownerId: m.ownerId,
    teamId: m.teamId,
    teamAccess: m.teamAccess,
    orgAccess: m.orgAccess,
    linkAccess: m.linkAccess,
    pinned: m.pinned,
    expiresAt: m.expiresAt,
    textRev: m.textRev,
    dataRev: m.dataRev,
    fileCount: m.fileCount,
    hasIndexHtml: m.hasIndexHtml,
    updatedAt: m.updatedAt,
    url: dashboardUrl(c, m.id),
  };
}

/** The item's page in the owner's dashboard (PLAN §6). */
function dashboardUrl(c: Ctx, id: string): string {
  return `${c.origin}/_/items/${encodeURIComponent(id)}`;
}

// ---------------------------------------------------------------------------
// Results

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function toolError(tool: string, args: Record<string, unknown>, body: ErrorBody): ToolResult {
  const h = hint(tool, args, body.error.code);
  return { content: [{ type: "text", text: JSON.stringify(h ? { ...body, hint: h } : body) }], isError: true };
}

/** The next step for errors an agent can recover from. */
export function hint(tool: string, args: Record<string, unknown>, code: ErrorCode): string | undefined {
  if (code === "read_only") return "This token is read-only: it can use item_get, item_links, item_list, comment_list and ui_guide. Ask the owner for a read-write token.";
  if (tool === "item_update_text" && (code === "conflict" || code === "precondition_required")) {
    return args.body !== undefined
      ? "The body changed since you read it (or you gave no ifRev). Re-read it with item_get, then apply your change as a targeted { oldText, newText } patch instead of replacing the whole body."
      : "oldText must occur exactly once in the current body. Re-read the body with item_get and retry with an oldText copied from it, long enough to be unique.";
  }
  if (tool === "item_update_data" && code === "conflict") {
    return "The data changed since you read it, or the path runs through a value that isn't an object. Re-read it with item_get and retry.";
  }
  if (tool === "item_update_data" && code === "precondition_required") {
    return 'Replacing an object or the whole document needs ifRev (the dataRev from item_get). Or use op "merge" to change only some fields.';
  }
  if (tool === "comment_add" && code === "conflict" && "quote" in args) {
    return "quote must be copied exactly from the item's current body. Read it with item_get and retry.";
  }
  if (tool.startsWith("comment_") && code === "not_found" && "thread" in args) return "No such thread. List them with comment_list.";
  if (tool === "comment_resolve" && code === "forbidden") return "You can resolve threads you started; others' need edit access to the item.";
  if (code === "not_found" && "item" in args) return "No such item, or you can't open it. Check the ID or slug with item_list.";
  if (code === "not_found" && "team" in args) return "No such team. Check its slug.";
  if (code === "forbidden" && tool === "item_share") return "Only the item's owner (or an owner of its team) can change its sharing, and only into teams you belong to.";
  if (code === "gone") return "The item was deleted.";
  return undefined;
}

// ---------------------------------------------------------------------------
// In-process API dispatch

type ApiInit = {
  query?: Record<string, string>;
  headers?: Record<string, string>;
  json?: unknown;
  raw?: Uint8Array;
  contentType?: string;
};

/** Calls the API and returns its parsed body, or throws the API's error as a GunkError. */
async function api(c: Ctx, route: ApiRoute, method: HttpMethod, init: ApiInit = {}): Promise<unknown> {
  return (await apiRaw(c, route, method, init)).body;
}

/**
 * Builds an /api request carrying the MCP caller's bearer token and attribution
 * headers (harness "mcp" unless the client named one), and runs handleApi on it.
 * The route is passed as matched, so pointers and paths need no URL encoding.
 */
async function apiRaw(
  c: Ctx,
  route: ApiRoute,
  method: HttpMethod,
  init: ApiInit = {},
): Promise<{ body: unknown; headers: Headers }> {
  const url = new URL("/api", c.url.origin);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const headers = new Headers(init.headers);
  headers.set("Authorization", c.request.headers.get("Authorization") ?? "");
  headers.set(HARNESS_HEADER, c.request.headers.get(HARNESS_HEADER) ?? "mcp");
  const thread = c.request.headers.get(THREAD_HEADER);
  if (thread) headers.set(THREAD_HEADER, thread);
  let body: Uint8Array | undefined;
  if (init.json !== undefined) {
    body = new TextEncoder().encode(JSON.stringify(init.json));
    headers.set("Content-Type", "application/json");
  } else if (init.raw) {
    body = init.raw;
    if (init.contentType) headers.set("Content-Type", init.contentType);
  }
  if (body) headers.set("Content-Length", String(body.byteLength));
  const request = new Request(url, { method, headers, ...(body ? { body } : {}) });

  const res = await handleApi(route, makeCtx(request, c.env, c.exec));
  const type = res.headers.get("Content-Type") ?? "";
  const parsed: unknown = type.includes("json") ? await res.json() : await res.text();
  if (res.status >= 400) {
    if (isErrorBody(parsed)) throw new GunkError(parsed.error.code, parsed.error.message, parsed.error.details);
    throw new GunkError("internal", `the API answered ${res.status}`);
  }
  return { body: parsed, headers: res.headers };
}

/** The revision in an ETag like "d12" or "t40". */
function etagRev(headers: Headers): number | null {
  const m = /^"[dt](\d+)"$/.exec(headers.get("ETag") ?? "");
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Arguments

function pick(a: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (a[k] !== undefined) out[k] = a[k];
  return out;
}

function str(a: Record<string, unknown>, k: string, required: true): string;
function str(a: Record<string, unknown>, k: string, required?: false): string | undefined;
function str(a: Record<string, unknown>, k: string, required = false): string | undefined {
  const v = a[k];
  if (v === undefined || v === null) {
    if (required) throw new GunkError("bad_request", `${k} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new GunkError("bad_request", `${k} must be a string`);
  return v;
}

function bool(a: Record<string, unknown>, k: string): boolean | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new GunkError("bad_request", `${k} must be a boolean`);
  return v;
}

function int(a: Record<string, unknown>, k: string): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new GunkError("bad_request", `${k} must be a non-negative integer`);
  }
  return v;
}

/** Standard base64 (padding optional, whitespace ignored). */
export function decodeBase64(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.replace(/=+$/, "").length % 4 === 1) {
    throw new GunkError("bad_request", "base64 is not valid base64");
  }
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
