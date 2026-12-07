// A small fetch wrapper for /api (PLAN §5.1, PLAN-AUTH §4.1). The session cookie
// rides along; the browser sends Origin and Sec-Fetch-Site, which the server checks.

import { linkRoot } from "@gunk/shared";
import type {
  ApiTokenRecord,
  DevicePeek,
  FileEntry,
  HistoryEntry,
  IndexRow,
  InviteRecord,
  Json,
  LinkAccess,
  ListQuery,
  ListRow,
  MemberAccess,
  OrgSettings,
  OwnerItemMeta,
  ResolvedAccess,
  Role,
  ShareInput,
  TeamMember,
  TeamRecord,
  TeamRole,
  TokenScope,
  UserRecord,
  UserRole,
  UserStatus,
} from "@gunk/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Called on any 401 outside /api/session and /api/auth: the session ran out. */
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
    if (res.status === 401 && !path.startsWith("/api/session") && !path.startsWith("/api/auth/")) onUnauthorized();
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
const seg = encodeURIComponent;

/** `GET /api/session`, as sent: older servers answer `{ authenticated, actor, scope, via }`; see me.ts. */
export type RawSession = {
  authenticated: boolean;
  /** null: a team service token. Absent: a server from before users and teams. */
  user?: (Partial<UserRecord> & { id: string; name: string }) | null;
  teams?: unknown;
  admin?: boolean;
  actor?: string;
  scope?: string;
  via?: string;
};
export type Providers = { github: boolean; password: boolean; legacyPassword: boolean; orgName: string };
export type InvitePreview = {
  kind: "join" | "reset";
  email: string | null;
  teamName: string | null;
  expiresAt: string;
  role?: UserRole;
  invitedBy?: string | null;
};
export type ItemSnapshot = {
  item: OwnerItemMeta;
  access: ResolvedAccess;
  files: FileEntry[];
  textRev: number;
  dataRev: number;
  body?: string;
  data?: Json;
};
export type ListScope = NonNullable<ListQuery["scope"]>;
export type ListParams = {
  q?: string;
  tag?: string;
  linkAccess?: LinkAccess;
  pinned?: boolean;
  scope?: ListScope;
  team?: string;
  cursor?: string;
  limit?: number;
};
/** `ListRow` from a server with users and teams; older ones leave out the display fields. */
export type ListItem = IndexRow & Partial<Pick<ListRow, "ownerName" | "teamSlug">>;
export type ShareResult = { item: OwnerItemMeta; viewUrl: string | null; editUrl: string | null };
export type ShareChange = ShareInput;
/** `role` is "read"/"write" from older servers, else the Role the capability carries. */
export type Opened = { url: string; expiresAt: string; role: "read" | "write" | Role };
export type MetaPatch = { title?: string; tags?: string[]; pinned?: boolean; ttl?: string | null; slug?: string | null };
export type CreateInput = {
  title: string;
  body?: string;
  tags?: string[];
  data?: Json;
  teamId?: string;
  teamAccess?: MemberAccess;
  orgAccess?: MemberAccess;
};
export type MePatch = { name?: string; email?: string | null; currentPassword?: string; password?: { current?: string; next: string } };
export type UserChange = { role?: UserRole; status?: UserStatus; name?: string; revokeSessions?: boolean };
export type InviteInput = { email?: string; role?: UserRole; teamId?: string; teamRole?: TeamRole; ttl?: string };
export type TokenInput = { name: string; scope: TokenScope; teamId?: string; ttl?: string };

/**
 * `{ users: [...] }` or a bare value: list routes wrap their rows in an object
 * named after them, as `/api/tokens` does; this reads either.
 */
export function unwrapKey<T>(res: unknown, key: string): T {
  if (res && typeof res === "object" && !Array.isArray(res) && key in res) return (res as Record<string, T>)[key]!;
  return res as T;
}

export const Api = {
  session: () => api<RawSession>("/api/session"),
  /** The legacy owner password (`POST /api/session`), for servers without `/api/auth/login`. */
  login: (password: string) => api<RawSession>("/api/session", { method: "POST", json: { password } }),
  logout: (everywhere = false) => api<RawSession>(everywhere ? "/api/session?all=1" : "/api/session", { method: "DELETE" }),

  providers: () => api<Providers>("/api/auth/providers"),
  /** Without an email: the owner password (while OWNER_PASSWORD is set). */
  signIn: (password: string, email?: string) =>
    api<RawSession>("/api/auth/login", { method: "POST", json: email ? { email, password } : { password } }),
  peekInvite: (invite: string) => api<InvitePreview>("/api/auth/invite", { method: "POST", json: { invite } }),
  register: (input: { invite: string; name?: string; email?: string; password: string }) =>
    api<RawSession>("/api/auth/register", { method: "POST", json: input }),
  /** Without `approve`: what's asking, for the page; with it, the decision. */
  device: async (userCode: string, approve?: boolean) =>
    unwrapKey<DevicePeek>(
      await api<unknown>("/api/auth/device/approve", { method: "POST", json: approve === undefined ? { userCode } : { userCode, approve } }),
      "device",
    ),

  patchMe: (patch: MePatch) => api<{ user?: UserRecord }>("/api/me", { method: "PATCH", json: patch }),
  unlinkIdentity: (provider: string) => api<unknown>(`/api/me/identities/${seg(provider)}`, { method: "DELETE" }),

  users: async () => unwrapKey<UserRecord[]>(await api<unknown>("/api/users"), "users"),
  patchUser: (id: string, change: UserChange) => api<{ user?: UserRecord }>(`/api/users/${seg(id)}`, { method: "PATCH", json: change }),
  resetUser: (id: string) => api<{ url: string }>(`/api/users/${seg(id)}/reset`, { method: "POST", json: {} }),

  invites: async () => unwrapKey<InviteRecord[]>(await api<unknown>("/api/invites"), "invites"),
  createInvite: (input: InviteInput) => api<{ invite: InviteRecord; url: string }>("/api/invites", { method: "POST", json: input }),
  revokeInvite: (id: string) => api<unknown>(`/api/invites/${seg(id)}`, { method: "DELETE" }),

  teams: async () => unwrapKey<TeamRecord[]>(await api<unknown>("/api/teams"), "teams"),
  createTeam: async (input: { slug: string; name: string }) =>
    unwrapKey<TeamRecord>(await api<unknown>("/api/teams", { method: "POST", json: input }), "team"),
  team: (idOrSlug: string) => api<{ team: TeamRecord; members: TeamMember[] }>(`/api/teams/${seg(idOrSlug)}`),
  patchTeam: async (id: string, patch: { name?: string; slug?: string; archived?: boolean }) =>
    unwrapKey<TeamRecord>(await api<unknown>(`/api/teams/${seg(id)}`, { method: "PATCH", json: patch }), "team"),
  setMember: (team: string, user: string, role: TeamRole) =>
    api<unknown>(`/api/teams/${seg(team)}/members/${seg(user)}`, { method: "PUT", json: { role } }),
  removeMember: (team: string, user: string) => api<unknown>(`/api/teams/${seg(team)}/members/${seg(user)}`, { method: "DELETE" }),

  settings: async () => unwrapKey<OrgSettings>(await api<unknown>("/api/settings"), "settings"),
  patchSettings: async (patch: Partial<OrgSettings>) =>
    unwrapKey<OrgSettings>(await api<unknown>("/api/settings", { method: "PATCH", json: patch }), "settings"),

  tokens: async (all = false) => unwrapKey<ApiTokenRecord[]>(await api<unknown>(all ? "/api/tokens?all=1" : "/api/tokens"), "tokens"),
  createToken: (input: TokenInput) => api<{ token: string; record: ApiTokenRecord }>("/api/tokens", { method: "POST", json: input }),
  deleteToken: (id: string) => api<unknown>(`/api/tokens/${seg(id)}`, { method: "DELETE" }),

  list(p: ListParams) {
    return api<{ items: ListItem[]; cursor: string | null }>(`/api/items?${listQuery(p)}`);
  },
  create: (input: CreateInput) =>
    api<{ item: OwnerItemMeta; viewUrl: string | null; editUrl: string | null }>("/api/items", { method: "POST", json: input }),
  get: (id: string, opts: { body?: boolean; data?: boolean } = {}) =>
    api<ItemSnapshot>(`${item(id)}?body=${opts.body ? 1 : 0}&data=${opts.data ? 1 : 0}`),
  patch: (id: string, patch: MetaPatch) => api<{ item: OwnerItemMeta }>(item(id), { method: "PATCH", json: patch }),
  remove: (id: string) => api<{ deletingAt: string }>(item(id), { method: "DELETE" }),
  share: (id: string, change: ShareChange) => api<ShareResult>(`${item(id)}/share`, { method: "POST", json: change }),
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

export function listQuery(p: ListParams): URLSearchParams {
  const q = new URLSearchParams();
  if (p.q) q.set("q", p.q);
  if (p.tag) q.set("tag", p.tag);
  if (p.linkAccess) q.set("linkAccess", p.linkAccess);
  if (p.pinned !== undefined) q.set("pinned", String(p.pinned));
  if (p.scope && p.scope !== "visible") q.set("scope", p.scope);
  if (p.team) q.set("team", p.team);
  if (p.cursor) q.set("cursor", p.cursor);
  q.set("limit", String(p.limit ?? 50));
  return q;
}

/** A refusal that a read capability would get past (a viewer asking for write). */
export function isWriteRefused(e: unknown): boolean {
  return e instanceof ApiError && (e.code === "forbidden" || e.code === "read_only");
}

/** Opens a write capability, or a read one when the caller may only view. */
export async function openBest(id: string): Promise<Opened> {
  try {
    return await Api.open(id, "write");
  } catch (e) {
    if (isWriteRefused(e)) return Api.open(id, "read");
    throw e;
  }
}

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
