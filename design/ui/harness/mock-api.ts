// Stands in for packages/web/src/lib/api.ts: the same exports, backed by fixtures.

import type { FileEntry, HistoryEntry, IndexRow, LinkAccess, OwnerItemMeta } from "@gunk/shared";
import type { ItemSnapshot, ListParams, MetaPatch, Opened, Session, ShareResult } from "../../../packages/web/src/lib/api";
import { fixtureDir, HISTORY, metaFor, NOTE_FILES, NOTE_ID, ROWS, SITE_FILES, SITE_ID, withAccess } from "./fixtures";

export type { ItemSnapshot, ListParams, MetaPatch, Opened, Session, ShareResult };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function setUnauthorizedHandler(_f: () => void): void {}

export async function api<T>(_path: string): Promise<T> {
  throw new ApiError(501, "not_implemented", "The harness has no server.");
}

/** Where an item's capability root points: its fixture files, served by Vite. */
export function rootFor(id: string): string {
  return `${location.origin}/fixture/${fixtureDir(id)}/`;
}

const rows = ROWS.map((r) => ({ ...r }));
const metas = new Map<string, OwnerItemMeta>(rows.map((r) => [r.id, metaFor(r)]));
const files = new Map<string, FileEntry[]>([
  [NOTE_ID, [...NOTE_FILES]],
  [SITE_ID, [...SITE_FILES]],
]);

const tick = <T>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 0));

function meta(id: string): OwnerItemMeta {
  const m = metas.get(id);
  if (!m) throw new ApiError(404, "not_found", "Not found.");
  return m;
}

function save(m: OwnerItemMeta): OwnerItemMeta {
  metas.set(m.id, m);
  const r = rows.find((x) => x.id === m.id);
  if (r) Object.assign(r, { title: m.title, tags: m.tags, pinned: m.pinned, expiresAt: m.expiresAt, linkAccess: m.linkAccess });
  return m;
}

function ttlMs(ttl: string): number {
  const n = Number.parseInt(ttl, 10);
  return n * (ttl.endsWith("h") ? 3_600_000 : ttl.endsWith("m") ? 60_000 : 86_400_000);
}

export const Api = {
  session: (): Promise<Session> => tick({ authenticated: true, actor: "owner" }),
  login: (password: string): Promise<Session> =>
    password === "wrong" ? Promise.reject(new ApiError(401, "unauthorized", "unauthorized")) : tick({ authenticated: true }),
  logout: (): Promise<Session> => tick({ authenticated: false }),

  list(p: ListParams): Promise<{ items: IndexRow[]; cursor: string | null }> {
    const q = p.q?.toLowerCase();
    const items = rows.filter(
      (r) =>
        (!q || r.title.toLowerCase().includes(q)) &&
        (!p.tag || r.tags.includes(p.tag)) &&
        (!p.linkAccess || r.linkAccess === p.linkAccess) &&
        (p.pinned === undefined || r.pinned === p.pinned),
    );
    return tick({ items, cursor: null });
  },
  create(input: { title: string }) {
    const id = `01JDX4Q8M7ZK2V9R3T6W1YB5C8new${rows.length}`;
    const r: IndexRow = { ...ROWS[5]!, id, title: input.title, excerpt: "", tags: [], linkAccess: "none", hasIndexHtml: false, fileCount: 0, totalBytes: 0, createdBy: "owner", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    rows.unshift(r);
    const m = save(metaFor(r));
    return tick({ item: m, viewUrl: null, editUrl: null });
  },
  get: (id: string): Promise<ItemSnapshot> => tick({ item: meta(id), files: files.get(id) ?? [], textRev: 42, dataRev: 12 }),
  patch(id: string, p: MetaPatch) {
    let m = { ...meta(id) };
    if (p.title !== undefined) m.title = p.title;
    if (p.tags !== undefined) m.tags = p.tags;
    if (p.pinned !== undefined) m.pinned = p.pinned;
    if (p.pinned) m.expiresAt = null;
    if (p.ttl !== undefined) m.expiresAt = p.ttl === null ? null : new Date(Date.now() + ttlMs(p.ttl)).toISOString();
    m = save(m);
    return tick({ item: m });
  },
  remove(id: string) {
    const i = rows.findIndex((r) => r.id === id);
    if (i >= 0) rows.splice(i, 1);
    return tick({ deletingAt: new Date().toISOString() });
  },
  share(id: string, linkAccess: LinkAccess, rotate?: "view" | "edit" | "both"): Promise<ShareResult> {
    const m = save(withAccess(meta(id), linkAccess));
    if (rotate) m.accessVersion++;
    return tick({ item: m, viewUrl: linkUrl(m.viewToken), editUrl: linkUrl(m.editToken) });
  },
  open: (id: string, role: "read" | "write" = "write"): Promise<Opened> =>
    tick({ url: rootFor(id), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), role }),
  history: (_id: string): Promise<HistoryEntry[]> => tick(HISTORY),
  restore: (_id: string, _historyId: string) => tick({ textRev: 43, dataRev: 12 }),
  async putFile(id: string, path: string, file: Blob) {
    return { file: addFile(id, path, file) };
  },
  async deleteFile(id: string, path: string) {
    files.set(id, (files.get(id) ?? []).filter((f) => f.path !== path));
    return { deleted: true };
  },
  textPatch: (_id: string, _o: string, _n: string) => tick({ textRev: 43 }),
};

function addFile(id: string, path: string, file: Blob): FileEntry {
  const entry: FileEntry = { path, contentType: file.type || "application/octet-stream", size: file.size, etag: `"${Date.now()}"`, updatedAt: new Date().toISOString() };
  files.set(id, [...(files.get(id) ?? []).filter((f) => f.path !== path), entry]);
  return entry;
}

export function uploadFile(id: string, path: string, file: Blob, onProgress?: (loaded: number, total: number) => void): Promise<FileEntry> {
  return new Promise((resolve) => {
    let loaded = 0;
    const step = () => {
      loaded = Math.min(file.size, loaded + Math.max(1, file.size / 10));
      onProgress?.(loaded, file.size);
      if (loaded < file.size) setTimeout(step, 80);
      else resolve(addFile(id, path, file));
    };
    step();
  });
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Share links as they'd look in production. */
export function linkUrl(token: string | null): string | null {
  return token ? `https://gunk.work/s/${token}/` : null;
}


export function openBest(id: string): Promise<Opened> {
  return Api.open(id, "write");
}
