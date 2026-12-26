// A small fetch wrapper for /api (PLAN §5.1, PLAN-AUTH §4.1). The session cookie
// rides along; the browser sends Origin and Sec-Fetch-Site, which the server checks.

import { linkRoot } from "@gunk/shared";
import type {
  AgentTranscript,
  Appearance,
  AgentKeyInput,
  AgentKeyStatus,
  AgentSettingsPatchInput,
  AgentSettingsView,
  ApiTokenRecord,
  AuthProviders,
  CapabilityRole,
  DevicePeek,
  DocumentIcon,
  FileEntry,
  HistoryEntry,
  InviteRecord,
  InvitesResponse,
  ItemMetaResponse,
  ItemResponse,
  ItemsResponse,
  Json,
  ListQuery,
  MemberAccess,
  OpenResponse,
  OrgSettings,
  SessionInfo,
  SessionResponse,
  SettingsResponse,
  ShareInput,
  ShareResponse,
  SignedOut,
  TeamMember,
  TeamRecord,
  TeamRole,
  TeamsResponse,
  TokenScope,
  TokensResponse,
  UserRecord,
  UserResponse,
  UserRole,
  UsersResponse,
  UserStatus,
  UserSummary,
} from "@gunk/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The error envelope's details, e.g. `{ reason: "agent_no_key" }`. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Called on any 401 outside /api/session and /api/auth: the session ran out. */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(f: () => void): void {
  onUnauthorized = f;
}

type Init = { signal?: AbortSignal; method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> };

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const headers: Record<string, string> = { "Gunk-Harness": "web", ...init.headers };
  let body = init.body;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(path, { signal: init.signal, method: init.method ?? "GET", headers, body: body ?? null, credentials: "same-origin" });
  const text = await res.text();
  const parsed: unknown = text ? safeJson(text) : null;
  if (!res.ok) {
    const e = (parsed as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
    if (res.status === 401 && !path.startsWith("/api/session") && !path.startsWith("/api/auth/")) onUnauthorized();
    throw new ApiError(res.status, e?.code ?? "http_" + res.status, e?.message ?? res.statusText, e?.details);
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

export type InvitePreview = {
  kind: "join" | "reset";
  email: string | null;
  teamName: string | null;
  expiresAt: string;
  role?: UserRole;
  invitedBy?: string | null;
};
export type ListScope = NonNullable<ListQuery["scope"]>;
export type ListParams = ListQuery;
export type MetaPatch = { icon?: DocumentIcon | null; title?: string; tags?: string[]; pinned?: boolean; ttl?: string | null; slug?: string | null };
export type CreateInput = {
  title: string;
  body?: string;
  tags?: string[];
  data?: Json;
  teamId?: string;
  teamAccess?: MemberAccess;
  orgAccess?: MemberAccess;
};
export type MePatch = {
  name?: string;
  email?: string | null;
  currentPassword?: string;
  password?: { current?: string; next: string };
  appearance?: Appearance | null;
};
export type UserChange = { role?: UserRole; status?: UserStatus; name?: string; revokeSessions?: boolean };
export type InviteInput = { email?: string; role?: UserRole; teamId?: string; teamRole?: TeamRole; ttl?: string };
export type TokenInput = { name: string; scope: TokenScope; teamId?: string; ttl?: string };

export const Api = {
  session: () => api<SessionResponse>("/api/session"),
  logout: (everywhere = false) => api<SignedOut>(everywhere ? "/api/session?all=1" : "/api/session", { method: "DELETE" }),

  providers: () => api<AuthProviders>("/api/auth/providers"),
  /** Without an email: the owner password (while OWNER_PASSWORD is set). */
  signIn: (password: string, email?: string) =>
    api<SessionInfo>("/api/auth/login", { method: "POST", json: email ? { email, password } : { password } }),
  peekInvite: (invite: string) => api<InvitePreview>("/api/auth/invite", { method: "POST", json: { invite } }),
  register: (input: { invite: string; name?: string; email?: string; password: string }) =>
    api<SessionInfo>("/api/auth/register", { method: "POST", json: input }),
  /** Without `approve`: what's asking, for the page; with it, the decision. */
  device: async (userCode: string, approve?: boolean) =>
    (await api<{ device: DevicePeek }>("/api/auth/device/approve", { method: "POST", json: approve === undefined ? { userCode } : { userCode, approve } }))
      .device,

  patchMe: (patch: MePatch) => api<UserResponse>("/api/me", { method: "PATCH", json: patch }),
  unlinkIdentity: (provider: string) => api<unknown>(`/api/me/identities/${seg(provider)}`, { method: "DELETE" }),

  /** Everyone, as far as the caller may see them. */
  users: async (): Promise<UserSummary[]> => (await api<UsersResponse>("/api/users")).users,
  /** Full records: only for an admin acting as admin (Settings → Users), who is sent them. */
  allUsers: async () => (await api<UsersResponse>("/api/users")).users as UserRecord[],
  patchUser: (id: string, change: UserChange) => api<UserResponse>(`/api/users/${seg(id)}`, { method: "PATCH", json: change }),
  resetUser: (id: string) => api<{ url: string }>(`/api/users/${seg(id)}/reset`, { method: "POST", json: {} }),

  invites: async () => (await api<InvitesResponse>("/api/invites")).invites,
  createInvite: (input: InviteInput) => api<{ invite: InviteRecord; url: string }>("/api/invites", { method: "POST", json: input }),
  revokeInvite: (id: string) => api<unknown>(`/api/invites/${seg(id)}`, { method: "DELETE" }),

  teams: async () => (await api<TeamsResponse>("/api/teams")).teams,
  createTeam: async (input: { slug: string; name: string }) => (await api<{ team: TeamRecord }>("/api/teams", { method: "POST", json: input })).team,
  team: (idOrSlug: string) => api<{ team: TeamRecord; members: TeamMember[] }>(`/api/teams/${seg(idOrSlug)}`),
  patchTeam: async (id: string, patch: { name?: string; slug?: string; archived?: boolean }) =>
    (await api<{ team: TeamRecord }>(`/api/teams/${seg(id)}`, { method: "PATCH", json: patch })).team,
  setMember: (team: string, user: string, role: TeamRole) =>
    api<{ member: TeamMember }>(`/api/teams/${seg(team)}/members/${seg(user)}`, { method: "PUT", json: { role } }),
  removeMember: (team: string, user: string) => api<unknown>(`/api/teams/${seg(team)}/members/${seg(user)}`, { method: "DELETE" }),

  settings: () => api<SettingsResponse>("/api/settings"),
  patchSettings: (patch: Partial<OrgSettings>) => api<SettingsResponse>("/api/settings", { method: "PATCH", json: patch }),

  agentKey: () => api<AgentKeyStatus>("/api/agent/key"),
  putAgentKey: (input: Partial<AgentKeyInput>) => api<AgentKeyStatus>("/api/agent/key", { method: "PUT", json: input }),
  deleteAgentKey: () => api<AgentKeyStatus>("/api/agent/key", { method: "DELETE" }),
  agentSettings: () => api<AgentSettingsView>("/api/settings/agent"),
  putOrgAgentKey: (input: Partial<AgentKeyInput>) => api<AgentSettingsView>("/api/settings/agent", { method: "PUT", json: input }),
  deleteOrgAgentKey: () => api<AgentSettingsView>("/api/settings/agent", { method: "DELETE" }),
  patchAgentSettings: (patch: AgentSettingsPatchInput) => api<AgentSettingsView>("/api/settings/agent", { method: "PATCH", json: patch }),

  tokens: async (all = false) => (await api<TokensResponse>(all ? "/api/tokens?all=1" : "/api/tokens")).tokens,
  createToken: (input: TokenInput) => api<{ token: string; record: ApiTokenRecord }>("/api/tokens", { method: "POST", json: input }),
  deleteToken: (id: string) => api<unknown>(`/api/tokens/${seg(id)}`, { method: "DELETE" }),

  list: (p: ListParams, signal?: AbortSignal) => api<ItemsResponse>(`/api/items?${listQuery(p)}`, { signal }),
  create: (input: CreateInput) => api<ShareResponse>("/api/items", { method: "POST", json: input }),
  get: (id: string, opts: { body?: boolean; data?: boolean } = {}) =>
    api<ItemResponse>(`${item(id)}?body=${opts.body ? 1 : 0}&data=${opts.data ? 1 : 0}`),
  patch: (id: string, patch: MetaPatch) => api<ItemMetaResponse>(item(id), { method: "PATCH", json: patch }),
  remove: (id: string) => api<{ deletingAt: string }>(item(id), { method: "DELETE" }),
  share: (id: string, change: ShareInput) => api<ShareResponse>(`${item(id)}/share`, { method: "POST", json: change }),
  /** `ttl` like "30d"; the server caps it (an hour if left out). */
  open: (id: string, role: CapabilityRole = "write", ttl?: string) =>
    api<OpenResponse>(`${item(id)}/open`, { method: "POST", json: ttl ? { role, ttl } : { role } }),
  /** A private copy of the item, owned by the caller. */
  fork: (id: string) => api<ShareResponse>(`${item(id)}/fork`, { method: "POST", json: {} }),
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
  agentTranscript: (id: string, page: { limit?: number; before?: number } = {}) => {
    const q = new URLSearchParams();
    if (page.limit !== undefined) q.set("limit", String(page.limit));
    if (page.before !== undefined) q.set("before", String(page.before));
    return api<AgentTranscript>(`/api/agent/items/${encodeURIComponent(id)}/transcript${q.size ? `?${q}` : ""}`);
  },
  agentPrompt: (id: string, content: string, requestId: string) =>
    api<{ conversationId: number; submissionId: number }>(`/api/agent/items/${encodeURIComponent(id)}/prompt`, { method: "POST", json: { content, requestId } }),
  agentAbort: (id: string) => api<{ withdrawn: number }>(`/api/agent/items/${encodeURIComponent(id)}/abort`, { method: "POST", json: {} }),
  textPatch: (id: string, oldText: string, newText: string) =>
    api<{ textRev: number }>(`${item(id)}/text/patch`, { method: "POST", json: { oldText, newText } }),
};

export function listQuery(p: ListParams): URLSearchParams {
  const q = new URLSearchParams();
  if (p.q) q.set("q", p.q);
  if (p.tag) q.set("tag", p.tag);
  if (p.linkAccess) q.set("linkAccess", p.linkAccess);
  if (p.pinned !== undefined) q.set("pinned", String(p.pinned));
  if (p.hasIndexHtml !== undefined) q.set("hasIndexHtml", String(p.hasIndexHtml));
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
export async function openBest(id: string, ttl?: string): Promise<OpenResponse> {
  try {
    return await Api.open(id, "write", ttl);
  } catch (e) {
    if (isWriteRefused(e)) return Api.open(id, "read", ttl);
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
      const e = (parsed as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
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
