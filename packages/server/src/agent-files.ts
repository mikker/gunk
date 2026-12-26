// The agent's file tools: an item's files are its app (index.html and what it
// loads), so these let the agent change the app where the person uses it.
// `list_files`, `read_file` (paged like read_item), `write_file`, `edit_file`
// (one string replaced, like edit_body), `delete_file`, and `ui_guide` (the
// kit's guide, as MCP hands it out). On the conversation's item only, with the
// user's own access (agent-call.ts): reading needs any role, changing what a
// file upload needs (member and write, ItemDO).
//
// Text files only (agent-file-text.ts isTextType), up to MAX_AGENT_FILE_BYTES:
// a binary is refused, never read or overwritten. Every write is conditional
// on the file as the tool read it (If-Match on its R2 etag; none for a new
// one), so the text before an edit, which its Undo carries, is exact, and a
// concurrent upload makes the tool fail rather than be overwritten.

import { defineTool, section } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import {
  type AgentEditDetails,
  type Caller,
  contentTypeFor,
  type FileEntry,
  filesKey,
  GunkError,
  type ItemDORpc,
  normalizeFilePath,
} from "@gunk/shared";
import { KIT_GUIDE } from "@gunk/kit";
import { fail, ok, onItem, type Result } from "./agent-call";
import { fileChange, fileUndo, isTextType, MAX_AGENT_FILE_BYTES, replaceOnce } from "./agent-file-text";
import { bodyWindow, MAX_READ_BODY_CHARS, READ_OUTPUT_BYTES } from "./agent-read";
import { AgentItemDoc } from "./agent-state";
import type { Env } from "./env";
import { writeFile } from "./files";

const context = BACKGROUND_CONTEXT;
const encoder = new TextEncoder();

function pathOf(input: string): string {
  const p = normalizeFilePath(input.replace(/^\.?\//, ""));
  if (!p.ok) throw new GunkError("bad_request", `bad path ${JSON.stringify(input)}: ${p.reason}`);
  return p.path;
}

const binary = (f: Pick<FileEntry, "path" | "contentType">) =>
  new GunkError("bad_request", `${f.path} is a binary file (${f.contentType}): you can only read and change text files`);

/** The manifest's entry for `path`, or null. Any role. */
async function entryOf(item: ItemDORpc, caller: Caller, path: string): Promise<FileEntry | null> {
  const r = await item.listFiles(caller);
  if (!r.ok) throw new GunkError(r.error.code, r.error.message);
  return r.value.find((f) => f.path === path) ?? null;
}

/** A text file as it is now: its text and the R2 etag of exactly those bytes. Refuses binaries and files over the cap. */
async function readText(env: Env, itemId: string, entry: FileEntry): Promise<{ text: string; etag: string }> {
  if (!isTextType(entry.contentType)) throw binary(entry);
  if (entry.size > MAX_AGENT_FILE_BYTES) throw new GunkError("too_large", `${entry.path} is over ${MAX_AGENT_FILE_BYTES} bytes, too big to read or change here`);
  const obj = await env.FILES.get(filesKey(itemId, entry.path));
  if (!obj) throw new GunkError("not_found", `no file ${entry.path}`);
  try {
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await obj.arrayBuffer()), etag: obj.etag };
  } catch {
    throw binary(entry);
  }
}

/** A text file's text (undefined over the cap: it can be replaced or deleted, but without Undo) and etag, before a write. */
const textBefore = (env: Env, itemId: string, entry: FileEntry): Promise<{ text: string | undefined; etag: string }> =>
  entry.size > MAX_AGENT_FILE_BYTES ? Promise.resolve({ text: undefined, etag: entry.etag }) : readText(env, itemId, entry);

/** Writes `text` to `path` only while it is still as read (`etag`; null: still absent), and reports it with its Undo. */
async function write(env: Env, item: ItemDORpc, caller: Caller, itemId: string, path: string, text: string, was: { text: string | null | undefined; etag: string | null; contentType: string }): Promise<Result> {
  const bytes = encoder.encode(text);
  if (bytes.byteLength > MAX_AGENT_FILE_BYTES) return fail(new GunkError("too_large", `the content is over ${MAX_AGENT_FILE_BYTES} bytes`));
  const r = await writeFile({ bucket: env.FILES, item, id: itemId, path, caller, bytes, contentType: was.contentType, ifMatch: was.etag });
  if (!r.ok) return fail(r.error.code === "conflict" ? new GunkError("conflict", `${path} changed meanwhile: read it again`) : r.error);
  const { file } = r.value;
  const undo = fileUndo(path, file.etag, was.text);
  const details: AgentEditDetails = { itemId, file: fileChange(path, was.etag === null ? null : (was.text ?? ""), text), ...(undo ? { undo } : {}) };
  return ok({ path, size: file.size, created: was.etag === null }, details);
}

export function fileTools(env: Env) {
  const listFiles = defineTool({
    name: "list_files",
    description: "List the current item's files (its app, when there's an index.html): path, content type, size, and whether it's text you can read and change.",
    parameters: obj({}),
    replay: "safe",
    execute: (_args, api) =>
      onItem(env, api, async (item, caller) => {
        const r = await item.listFiles(caller);
        if (!r.ok) return fail(r.error);
        return ok({ files: r.value.map((f) => ({ path: f.path, contentType: f.contentType, size: f.size, text: isTextType(f.contentType) })) });
      }),
  });

  const readFile = defineTool({
    name: "read_file",
    description:
      `Read one of the current item's text files. It comes in windows of at most ${MAX_READ_BODY_CHARS} characters: when truncated is true, call again with offset set to next for the rest. ` +
      `Binary files (images, fonts…) can't be read.`,
    parameters: obj({
      path: str({ description: 'The file\'s path, e.g. "index.html" or "src/app.js"' }),
      offset: opt(int({ minimum: 0, description: "Where to start, in characters (default 0)" })),
      length: opt(int({ minimum: 1, maximum: MAX_READ_BODY_CHARS, description: `How many characters to read (default and most ${MAX_READ_BODY_CHARS})` })),
    }),
    replay: "safe",
    outputLimits: { maxBytes: READ_OUTPUT_BYTES },
    execute: (args, api) =>
      onItem(env, api, async (item, caller, itemId) => {
        const path = pathOf(args.path);
        const entry = await entryOf(item, caller, path);
        if (!entry) return fail(new GunkError("not_found", `no file ${path}: list_files lists them`));
        const { text } = await readText(env, itemId, entry);
        const w = bodyWindow(text, args.offset, args.length);
        return ok({ path, contentType: entry.contentType, text: w.body, length: w.bodyLength, offset: w.offset, truncated: w.truncated, ...(w.next !== undefined ? { next: w.next } : {}) });
      }),
  });

  const writeFileTool = defineTool({
    name: "write_file",
    description:
      `Create a text file in the current item, or replace one whole. For a small change to an existing file use edit_file instead. ` +
      `Paths are relative ("index.html", "app.js"); the extension sets the content type. At most ${MAX_AGENT_FILE_BYTES} bytes.`,
    parameters: obj({ path: str(), content: str() }),
    execute: (args, api) =>
      onItem(env, api, async (item, caller, itemId) => {
        const path = pathOf(args.path);
        const entry = await entryOf(item, caller, path);
        if (!entry) {
          const contentType = contentTypeFor(path);
          if (!isTextType(contentType)) return fail(new GunkError("bad_request", `${path} isn't a text file by its extension: use one like .html, .js, .css, .json, .md or .txt`));
          return write(env, item, caller, itemId, path, args.content, { text: null, etag: null, contentType });
        }
        if (!isTextType(entry.contentType)) return fail(binary(entry));
        const was = await textBefore(env, itemId, entry);
        return write(env, item, caller, itemId, path, args.content, { ...was, contentType: entry.contentType });
      }),
  });

  const editFile = defineTool({
    name: "edit_file",
    description:
      "Edit one of the current item's text files: replace exactly one occurrence of oldText with newText. Copy oldText from read_file, long enough to be unique; an empty newText deletes it.",
    parameters: obj({ path: str(), oldText: str({ minLength: 1 }), newText: str() }),
    execute: (args, api) =>
      onItem(env, api, async (item, caller, itemId) => {
        const path = pathOf(args.path);
        const entry = await entryOf(item, caller, path);
        if (!entry) return fail(new GunkError("not_found", `no file ${path}: list_files lists them`));
        const was = await readText(env, itemId, entry);
        const next = replaceOnce(was.text, args.oldText, args.newText);
        if (typeof next !== "string") {
          return fail(new GunkError("conflict", `oldText must occur exactly once in ${path}; it occurs ${next.found === 0 ? "nowhere" : "more than once"}`));
        }
        return write(env, item, caller, itemId, path, next, { ...was, contentType: entry.contentType });
      }),
  });

  const deleteFile = defineTool({
    name: "delete_file",
    description: "Delete one of the current item's text files. Deleting index.html turns the app back into a plain document.",
    parameters: obj({ path: str() }),
    execute: (args, api) =>
      onItem(env, api, async (item, caller, itemId) => {
        const path = pathOf(args.path);
        const entry = await entryOf(item, caller, path);
        if (!entry) return fail(new GunkError("not_found", `no file ${path}`));
        if (!isTextType(entry.contentType)) return fail(binary(entry));
        const was = await textBefore(env, itemId, entry);
        const r = await item.deleteFile(caller, path, { ifMatch: was.etag });
        if (!r.ok) return fail(r.error.code === "conflict" ? new GunkError("conflict", `${path} changed meanwhile: read it again`) : r.error);
        await env.FILES.delete(filesKey(itemId, path));
        const undo = fileUndo(path, null, was.text);
        const details: AgentEditDetails = { itemId, file: fileChange(path, was.text ?? "", null), ...(undo ? { undo } : {}) };
        return ok({ deleted: path }, details);
      }),
  });

  const uiGuide = defineTool({
    name: "ui_guide",
    description: "Gunk's guide to building an app's UI with its kit (/_kit.css). Read it before you build or restyle an app's UI, unless you were told how it should look.",
    parameters: obj({}),
    replay: "safe",
    execute: async () => ({ output: [{ type: "text" as const, text: KIT_GUIDE }] }),
  });

  return [listFiles, readFile, writeFileTool, editFile, deleteFile, uiGuide];
}

/** What the system prompt says about the item's app: its files, the sandbox and the SDK, and the kit. */
export const appSection = section("app", async (input) => {
  const s = await input.read.snapshot(AgentItemDoc, input.conversationId, context);
  if (!s?.itemId) return undefined;
  if (s.kind !== "app") {
    return "The item has no app. Its files (list_files) can make one: an index.html turns it into an app the item page runs. Make one only when asked.";
  }
  return [
    "The item is an app: its files (list_files) are a small web app the user is running in the item page right now, starting at index.html, and every change you make to a file shows there within a second.",
    "Change the app with edit_file for small changes and write_file for new files or rewrites; read a file before changing it. Keep its code plain HTML, CSS and JavaScript, with no build step.",
    "The app runs in a sandboxed frame on an opaque origin: it has no cookies, no network beyond its own item, and localStorage only in memory.",
    "Pages load the SDK with <script src=\"/_sdk.js\"></script>, which gives window.gunk: gunk.data.get(pointer?), gunk.data.set/merge/push/del(pointer, value), gunk.data.subscribe(fn) for the item's shared JSON data (persist state there; it syncs live between everyone who has the app open), gunk.text.get/patch/subscribe for the Markdown body, and gunk.presence.set/subscribe.",
    "Keep URLs relative (./app.js), except /_sdk.js and /_kit.css.",
    "Before you build or restyle the app's UI without being told how it should look, call ui_guide and follow it.",
  ].join(" ");
});
