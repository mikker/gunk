// A small fetch wrapper for /api (PLAN §5.1). The owner session cookie rides
// along; the browser sends Origin and Sec-Fetch-Site, which the server checks.

import { linkRoot } from "@gunk/shared";
import type { FileEntry, HistoryEntry, IndexRow, Json, LinkAccess, OwnerItemMeta } from "@gunk/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Called on any 401 outside /api/session: the session ran out. */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(f: () => void): void {
  onUnauthorized = f;
}

type Init = { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> };

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const headers: Record<string, string> = { "Gunk-Harness": "web", ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(path, { method: init.method ?? "GET", headers, body: body ?? null, credentials: "same-origin" });
  const text = await res.text();
  const parsed: unknown = text ? safeJson(text) : null;
  if (!res.ok) {
    const e = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 401 && !path.startsWith("/api/session")) onUnauthorized();
    throw new ApiError(res.status, e?.code ?? "http_" + res.status, e?.message ?? res.statusText);
  }
  return parsed as T;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

const item = (id: string) => `/api/items/${encodeURIComponent(id)}`;

export type Session = { authenticated: boolean; actor?: string; scope?: string; via?: string };
export type ItemSnapshot = { item: OwnerItemMeta; files: FileEntry[]; textRev: number; dataRev: number; body?: string; data?: Json };
export type ListParams = { q?: string; tag?: string; linkAccess?: LinkAccess; pinned?: boolean; cursor?: string; limit?: number };
export type ShareResult = { item: OwnerItemMeta; viewUrl: string | null; editUrl: string | null };
export type Opened = { url: string; expiresAt: string; role: "read" | "write" };
export type MetaPatch = { title?: string; tags?: string[]; pinned?: boolean; ttl?: string | null; slug?: string | null };

export const Api = {
  session: () => api<Session>("/api/session"),
  login: (password: string) => api<Session>("/api/session", { method: "POST", json: { password } }),
  logout: () => api<Session>("/api/session", { method: "DELETE" }),

  list(p: ListParams) {
    const q = new URLSearchParams();
    if (p.q) q.set("q", p.q);
    if (p.tag) q.set("tag", p.tag);
    if (p.linkAccess) q.set("linkAccess", p.linkAccess);
    if (p.pinned !== undefined) q.set("pinned", String(p.pinned));
    if (p.cursor) q.set("cursor", p.cursor);
    q.set("limit", String(p.limit ?? 50));
    return api<{ items: IndexRow[]; cursor: string | null }>(`/api/items?${q}`);
  },
  create: (input: { title: string; body?: string; tags?: string[]; data?: Json }) =>
    api<{ item: OwnerItemMeta; viewUrl: string | null; editUrl: string | null }>("/api/items", { method: "POST", json: input }),
  get: (id: string, opts: { body?: boolean; data?: boolean } = {}) =>
    api<ItemSnapshot>(`${item(id)}?body=${opts.body ? 1 : 0}&data=${opts.data ? 1 : 0}`),
  patch: (id: string, patch: MetaPatch) => api<{ item: OwnerItemMeta }>(item(id), { method: "PATCH", json: patch }),
  remove: (id: string) => api<{ deletingAt: string }>(item(id), { method: "DELETE" }),
  share: (id: string, linkAccess: LinkAccess, rotate?: "view" | "edit" | "both") =>
    api<ShareResult>(`${item(id)}/share`, { method: "POST", json: rotate ? { linkAccess, rotate } : { linkAccess } }),
  open: (id: string, role: "read" | "write" = "write") => api<Opened>(`${item(id)}/open`, { method: "POST", json: { role } }),
  history: (id: string) => api<HistoryEntry[]>(`${item(id)}/history`),
  restore: (id: string, historyId: string) =>
    api<{ textRev: number; dataRev: number }>(`${item(id)}/restore`, { method: "POST", json: { historyId } }),
  putFile: (id: string, path: string, file: Blob) =>
    // fetch sets Content-Length from a Blob body, which the server requires.
    api<{ file: FileEntry }>(`${item(id)}/files/${encodePath(path)}`, {
      method: "PUT",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    }),
  deleteFile: (id: string, path: string) => api<{ deleted: boolean }>(`${item(id)}/files/${encodePath(path)}`, { method: "DELETE" }),
  textPatch: (id: string, oldText: string, newText: string) =>
    api<{ textRev: number }>(`${item(id)}/text/patch`, { method: "POST", json: { oldText, newText } }),
};

/**
 * `PUT /api/items/:id/files/<path>` through XMLHttpRequest, which (unlike fetch)
 * reports upload progress. It sets Content-Length from the Blob, as the server requires.
 */
export function uploadFile(id: string, path: string, file: Blob, onProgress?: (loaded: number, total: number) => void): Promise<FileEntry> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${item(id)}/files/${encodePath(path)}`);
    xhr.setRequestHeader("Gunk-Harness", "web");
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : file.size);
    xhr.onerror = () => reject(new ApiError(0, "network", "Upload failed. Check your connection."));
    xhr.onload = () => {
      const parsed = xhr.responseText ? safeJson(xhr.responseText) : null;
      if (xhr.status >= 200 && xhr.status < 300) return resolve((parsed as { file: FileEntry }).file);
      const e = (parsed as { error?: { code?: string; message?: string } } | null)?.error;
      if (xhr.status === 401) onUnauthorized();
      reject(new ApiError(xhr.status, e?.code ?? "http_" + xhr.status, e?.message ?? xhr.statusText));
    };
    xhr.send(file);
  });
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** The guest link for a token (`/s/<token>/`), as the API builds it. */
export function linkUrl(token: string | null): string | null {
  return token ? `${location.origin}${linkRoot(token)}/` : null;
}
