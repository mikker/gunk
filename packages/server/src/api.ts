// The control API, /api/* (PLAN §5.1). Bearer token, or the owner cookie with
// same-origin checks. Responses are JSON and `Cache-Control: private, no-store`.
//
// Response shapes (for the CLI, MCP and web lanes):
//   GET    /api/session              { authenticated, actor?, scope?, via? }
//   POST   /api/session { password } { authenticated: true, actor, scope, via } + Set-Cookie
//   DELETE /api/session              { authenticated: false } + cleared cookie
//   POST   /api/items                201 { item: OwnerItemMeta, viewUrl, editUrl }
//   GET    /api/items                { items: IndexRow[], cursor }
//   GET    /api/items/:item          { item, files, textRev, dataRev, body, data }   (?body=0, ?data=0 to skip)
//   PATCH  /api/items/:item          { item }
//   DELETE /api/items/:item          202 { deletingAt }
//   POST   /api/items/:item/share    { item, viewUrl, editUrl }   (a URL is null while that link is inactive)
//   POST   /api/items/:item/open     { url, expiresAt, role }   (ro tokens: role "read" only)
//   GET    /api/items/:item/history  HistoryEntry[]
//   POST   /api/items/:item/restore  { textRev, dataRev }
//   PUT    /api/items/:item/files/*  { file: FileEntry, summary }
//   DELETE /api/items/:item/files/*  { deleted, summary }
//   …/data[/*ptr], …/text, …/text/patch   proxied to ItemDO.fetch (same semantics as <root>/_data, _text)
//   POST   /api/tokens               201 { token, record }   (admin)
//   GET    /api/tokens               { tokens }              (admin)
//   DELETE /api/tokens/:id           { deleted: true }       (admin)
//
//   /api/auth/*, /api/me*, /api/users*, /api/invites*, /api/teams*, /api/settings
//                                    501 not_implemented (PLAN-AUTH Wave 1)
//
// Every principal acts as LEGACY_OWNER_ID with admin for now (PLAN-AUTH Wave 0).
// Attribution: actor "owner" (cookie, harness "web"), "token:<name>", or
// "token:bootstrap". Clients may add `Gunk-Harness` and `Gunk-Thread` headers.

import {
  type ApiRoute,
  type Caller,
  capRoot,
  type CapabilityRole,
  type CreateItemInput,
  errorResponse,
  expiresAtFromTtl,
  isJson,
  isValidSlug,
  type Json,
  type LinkAccess,
  LIMITS,
  linkRoot,
  type ListQuery,
  looksLikeId,
  type MetaPatch,
  mintId,
  parseBearer,
  parseTtl,
  sessionClearCookie,
  sessionSetCookie,
  type ShareTokens,
  signCapability,
  signSession,
  GunkError,
  type TokenScope,
  verifyId,
  setItemFetchContext,
  type ItemFetchTarget,
  LEGACY_OWNER_ID,
  type Grant,
  type Viewer,
} from "@gunk/shared";
import {
  attribution,
  clientIp,
  hasSession,
  isHttps,
  loginOriginProblem,
  type Principal,
  sameOriginProblem,
  sameSecret,
} from "./auth";
import { type Ctx, indexStub, itemStub, json, readJsonObject, rpcError, unwrap } from "./context";
import { deleteFile, putFile } from "./files";
import { withPrivateCache } from "./headers";
import { maxJsonBodyBytes } from "./limits";

export async function handleApi(route: ApiRoute, c: Ctx): Promise<Response> {
  switch (route.name) {
    case "auth.providers":
    case "auth.login":
    case "auth.github":
    case "auth.github_callback":
    case "auth.invite":
    case "auth.register":
    case "auth.device":
    case "auth.device_token":
    case "auth.device_approve":
    case "me.patch":
    case "me.identity":
    case "users.list":
    case "user.patch":
    case "user.reset":
    case "invites.list":
    case "invites.create":
    case "invite.delete":
    case "teams.list":
    case "teams.create":
    case "team.get":
    case "team.patch":
    case "team.member":
    case "settings.get":
    case "settings.patch":
      throw new GunkError("not_implemented", "users and teams are not implemented yet");
    case "session.get":
      return sessionGet(c);
    case "session.login":
      return sessionLogin(c);
    case "session.logout":
      return sessionLogout(c);
  }

  const p = await authenticate(c);
  // ro tokens may only read; POST …/open is a read when it mints a read capability (openItem checks the role).
  const reads = c.request.method === "GET" || c.request.method === "HEAD" || route.name === "item.open";
  if (!reads && p.scope === "ro") throw new GunkError("read_only", "this token is read-only");

  switch (route.name) {
    case "tokens.create":
    case "tokens.list":
    case "tokens.delete":
      if (p.scope !== "admin") throw new GunkError("forbidden", "managing tokens needs an admin token");
      return tokens(route, c);
    case "items.create":
      return createItem(c, p);
    case "items.list":
      return listItems(c);
  }

  const id = await resolveItem(c, route.item);
  const item = itemStub(c.env, id);
  const caller: Caller = { grant: ownerGrant(p), by: p.by };

  switch (route.name) {
    case "item.get": {
      const q = c.url.searchParams;
      const snap = unwrap(await item.getItem(caller, { body: q.get("body") !== "0", data: q.get("data") !== "0" }));
      const { meta, ...rest } = snap;
      return json({ item: meta, ...rest });
    }
    case "item.patch":
      return patchItem(c, id, caller);
    case "item.delete":
      return json(unwrap(await item.delete(caller)), 202);
    case "item.share": {
      const b = await readJsonObject(c.request);
      const linkAccess = parseLinkAccess(b.linkAccess, "linkAccess");
      if (!linkAccess) throw new GunkError("bad_request", "linkAccess is required");
      const rotate = b.rotate;
      if (rotate !== undefined && rotate !== "view" && rotate !== "edit" && rotate !== "both") {
        throw new GunkError("bad_request", 'rotate must be "view", "edit" or "both"');
      }
      const r = unwrap(await item.share(caller, rotate ? { linkAccess, rotate } : { linkAccess }));
      return json({ item: r.meta, ...shareUrls(c, r.tokens) });
    }
    case "item.open":
      return openItem(c, id, caller, p);
    case "item.history":
      return json(unwrap(await item.listHistory(caller)));
    case "item.restore": {
      const b = await readJsonObject(c.request);
      if (typeof b.historyId !== "string" || !b.historyId) throw new GunkError("bad_request", "historyId is required");
      return json(unwrap(await item.restore(caller, b.historyId)));
    }
    case "item.file":
      return withPrivateCache(
        c.request.method === "PUT"
          ? await putFile({ request: c.request, bucket: c.env.FILES, item, id, path: route.path, caller, rpcError, maxBytes: c.limits.fileBytes })
          : await deleteFile({ bucket: c.env.FILES, item, id, path: route.path, caller, rpcError }),
      );
    case "item.data":
      return proxy(c, id, caller, { kind: "data", pointer: route.pointer });
    case "item.text":
      return proxy(c, id, caller, { kind: "text" });
    case "item.text_patch":
      return proxy(c, id, caller, { kind: "text_patch" });
  }
}

// ---------------------------------------------------------------------------
// Authentication

/**
 * Every principal is still the single owner (PLAN-AUTH Wave 0): LEGACY_OWNER_ID
 * with admin, at the scope of its token or session.
 */
function ownerGrant(p: Principal): Grant {
  return { kind: "user", uid: LEGACY_OWNER_ID, admin: true, teams: {}, scope: p.scope };
}

const OWNER_VIEWER: Viewer = { uid: LEGACY_OWNER_ID, admin: true, teams: {} };

/** Bearer token first; else the session cookie with the same-origin checks. Throws 401/403. */
export async function authenticate(c: Ctx): Promise<Principal> {
  const bearer = parseBearer(c.request.headers.get("Authorization"));
  if (bearer) {
    const v = await c.state.tokens.verify(bearer, {
      bootstrapToken: c.env.BOOTSTRAP_TOKEN,
      index: () => indexStub(c.env),
      waitUntil: (pr) => c.exec.waitUntil(pr),
    });
    if (!v) throw new GunkError("unauthorized", "invalid token");
    return { scope: v.scope, by: attribution(v.actor, c.request), via: v.via, ...(v.tokenId ? { tokenId: v.tokenId } : {}) };
  }
  if (await hasSession(c.request, await c.key())) {
    const problem = sameOriginProblem(c.request, c.origin);
    if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
    return { scope: "admin", by: attribution("owner", c.request, "web"), via: "session" };
  }
  throw new GunkError("unauthorized", "authentication required");
}

async function sessionGet(c: Ctx): Promise<Response> {
  try {
    const p = await authenticate(c);
    return json({ authenticated: true, actor: p.by.actor, scope: p.scope, via: p.via });
  } catch (e) {
    if (e instanceof GunkError && (e.code === "unauthorized" || e.code === "forbidden")) {
      return json({ authenticated: false });
    }
    throw e;
  }
}

async function sessionLogin(c: Ctx): Promise<Response> {
  const problem = loginOriginProblem(c.request, c.origin);
  if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
  const b = await readJsonObject(c.request);
  const password = b.password;
  const right = await c.state.logins.attempt(clientIp(c.request), async () =>
    typeof password === "string" && !!c.env.OWNER_PASSWORD && (await sameSecret(password, c.env.OWNER_PASSWORD)),
  );
  if (right === null) {
    return errorResponse("rate_limited", "too many login attempts; wait a minute", {
      headers: { "Retry-After": "60", "Cache-Control": "private, no-store" },
    });
  }
  if (!right) throw new GunkError("unauthorized", "wrong password");
  const value = await signSession(await c.key(), { uid: LEGACY_OWNER_ID, version: 0, expiresAtMs: Date.now() + LIMITS.sessionTtlMs });
  return json({ authenticated: true, actor: "owner", scope: "admin", via: "session" }, 200, {
    "Set-Cookie": sessionSetCookie(value, { secure: isHttps(c.origin), maxAgeSeconds: LIMITS.sessionTtlMs / 1000 }),
  });
}

async function sessionLogout(c: Ctx): Promise<Response> {
  const problem = loginOriginProblem(c.request, c.origin);
  if (problem) throw new GunkError("forbidden", `cross-site request refused: ${problem}`);
  return json({ authenticated: false }, 200, { "Set-Cookie": sessionClearCookie({ secure: isHttps(c.origin) }) });
}

// ---------------------------------------------------------------------------
// Items

/** `:idOrSlug` -> a verified ID. IDs are checked by tag (no DO is touched for a forged one); slugs go through IndexDO. */
export async function resolveItem(c: Ctx, idOrSlug: string): Promise<string> {
  if (looksLikeId(idOrSlug)) {
    if (await verifyId(await c.key(), idOrSlug)) return idOrSlug;
  } else if (isValidSlug(idOrSlug)) {
    const id = await indexStub(c.env).resolveSlug(idOrSlug);
    if (id) return id;
  }
  throw new GunkError("not_found", "no such item");
}

async function createItem(c: Ctx, p: Principal): Promise<Response> {
  const b = await readJsonObject(c.request, maxJsonBodyBytes(c.limits));
  const title = parseTitle(b.title) ?? "Untitled";
  const tags = parseTags(b.tags) ?? [];
  const slug = parseSlug(b.slug) ?? null;
  const linkAccess = parseLinkAccess(b.linkAccess, "linkAccess") ?? "none";
  if (b.pinned !== undefined && typeof b.pinned !== "boolean") throw new GunkError("bad_request", "pinned must be a boolean");
  const pinned = b.pinned === true;
  const expiresAt = parseTtlField(b.ttl);
  if (pinned && expiresAt) throw new GunkError("bad_request", "an item can't be pinned and have a ttl");
  if (b.body !== undefined && typeof b.body !== "string") throw new GunkError("bad_request", "body must be a string");
  if (b.data !== undefined && !isJson(b.data)) throw new GunkError("bad_request", "data must be JSON");

  const id = await mintId(await c.key());
  const index = indexStub(c.env);
  if (slug) unwrap(await index.claimSlug(slug, id));

  const input: CreateItemInput = {
    id,
    title,
    slug,
    tags,
    linkAccess,
    ownerId: LEGACY_OWNER_ID,
    teamId: null,
    teamAccess: "none",
    orgAccess: "none",
    pinned,
    expiresAt: expiresAt ?? null,
    by: p.by,
    ...(b.body !== undefined ? { body: b.body as string } : {}),
    ...(b.data !== undefined ? { data: b.data as Json } : {}),
  };
  const r = await itemStub(c.env, id).create(input).catch((e: unknown) => {
    if (slug) c.exec.waitUntil(index.releaseSlug(slug, id).catch(() => {}));
    throw e;
  });
  if (!r.ok) {
    if (slug) await index.releaseSlug(slug, id).catch(() => {});
    return rpcError(r.error);
  }
  return json({ item: r.value.meta, ...shareUrls(c, r.value.tokens) }, 201);
}

async function listItems(c: Ctx): Promise<Response> {
  const q = c.url.searchParams;
  const query: ListQuery = {};
  const s = q.get("q");
  if (s) query.q = s.slice(0, 200);
  const tag = q.get("tag");
  if (tag) query.tag = tag;
  const la = q.get("linkAccess");
  if (la) query.linkAccess = parseLinkAccess(la, "linkAccess")!;
  const pinned = q.get("pinned");
  if (pinned !== null) {
    if (pinned !== "true" && pinned !== "false") throw new GunkError("bad_request", "pinned must be true or false");
    query.pinned = pinned === "true";
  }
  const limit = q.get("limit");
  if (limit !== null) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new GunkError("bad_request", "limit must be 1-200");
    query.limit = n;
  }
  const cursor = q.get("cursor");
  if (cursor) query.cursor = cursor;
  return json(await indexStub(c.env).list(query, OWNER_VIEWER));
}

async function patchItem(c: Ctx, id: string, caller: Caller): Promise<Response> {
  const b = await readJsonObject(c.request);
  const patch: MetaPatch = {};
  const title = parseTitle(b.title);
  if (title !== undefined) patch.title = title;
  const tags = parseTags(b.tags);
  if (tags !== undefined) patch.tags = tags;
  if (b.pinned !== undefined) {
    if (typeof b.pinned !== "boolean") throw new GunkError("bad_request", "pinned must be a boolean");
    patch.pinned = b.pinned;
  }
  if (b.ttl !== undefined) {
    if (b.pinned === true && b.ttl !== null) throw new GunkError("bad_request", "an item can't be pinned and have a ttl");
    patch.expiresAt = b.ttl === null ? null : parseTtlField(b.ttl)!;
  }
  const item = itemStub(c.env, id);
  if (b.slug === undefined) return json({ item: unwrap(await item.patchMeta(caller, patch)) });

  // Slug change: claim the new one first, then release the old one once ItemDO took it.
  const slug = b.slug === null ? null : parseSlug(b.slug)!;
  const before = unwrap(await item.getMeta(caller));
  if (slug === before.slug) return json({ item: unwrap(await item.patchMeta(caller, patch)) });
  const index = indexStub(c.env);
  if (slug) unwrap(await index.claimSlug(slug, id));
  const r = await item.patchMeta(caller, { ...patch, slug });
  if (!r.ok) {
    if (slug) await index.releaseSlug(slug, id).catch(() => {});
    return rpcError(r.error);
  }
  if (before.slug) await index.releaseSlug(before.slug, id).catch(() => {});
  return json({ item: r.value });
}

async function openItem(c: Ctx, id: string, caller: Caller, p: Principal): Promise<Response> {
  const b = await readJsonObject(c.request);
  const canWrite = p.scope !== "ro";
  let role: CapabilityRole;
  if (b.role === undefined) role = canWrite ? "write" : "read";
  else if (b.role === "read" || b.role === "write") role = b.role;
  else throw new GunkError("bad_request", 'role must be "read" or "write"');
  if (role === "write" && !canWrite) throw new GunkError("read_only", "a read-only token can only open read capabilities");
  let ttlMs: number = LIMITS.ownerCapTtlMs;
  if (b.ttl !== undefined) {
    const ms = typeof b.ttl === "string" ? parseTtl(b.ttl, LIMITS.ownerCapMaxTtlMs) : null;
    if (ms === null) throw new GunkError("bad_request", "ttl must look like 30m, 2h or 7d (at most 30d)");
    ttlMs = ms;
  }
  const opened = unwrap(await itemStub(c.env, id).openCapability(caller, role));
  const e = Math.floor((Date.now() + ttlMs) / 1000);
  const cap = await signCapability(await c.key(), { i: id, r: opened.role, v: opened.accessVersion, e, u: LEGACY_OWNER_ID });
  return json({ url: `${c.origin}${capRoot(cap)}/`, expiresAt: new Date(e * 1000).toISOString(), role });
}

/** Data/text routes share ItemDO's artifact-facade semantics (§5.1). */
async function proxy(c: Ctx, id: string, caller: Caller, target: ItemFetchTarget): Promise<Response> {
  const res = await itemStub(c.env, id).fetch(setItemFetchContext(c.request, { id, caller, target }));
  return withPrivateCache(res);
}

function shareUrls(c: Ctx, t: ShareTokens): { viewUrl: string | null; editUrl: string | null } {
  return {
    viewUrl: t.viewToken ? `${c.origin}${linkRoot(t.viewToken)}/` : null,
    editUrl: t.editToken ? `${c.origin}${linkRoot(t.editToken)}/` : null,
  };
}

// ---------------------------------------------------------------------------
// Tokens

async function tokens(route: Extract<ApiRoute, { name: `tokens.${string}` }>, c: Ctx): Promise<Response> {
  const index = indexStub(c.env);
  switch (route.name) {
    case "tokens.list":
      return json({ tokens: await index.listTokens({ all: true }) });
    case "tokens.create": {
      const b = await readJsonObject(c.request);
      if (typeof b.name !== "string") throw new GunkError("bad_request", "name is required");
      const scope = (b.scope ?? "rw") as TokenScope;
      const owner = { userId: LEGACY_OWNER_ID, teamId: null, createdBy: LEGACY_OWNER_ID };
      return json(unwrap(await index.createToken({ name: b.name, scope, ...owner })), 201);
    }
    case "tokens.delete": {
      const r = unwrap(await index.deleteToken(route.tokenId));
      c.state.tokens.forget(route.tokenId);
      return json(r);
    }
  }
}

// ---------------------------------------------------------------------------
// Field parsing

function parseTitle(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.length > LIMITS.titleMaxLength) {
    throw new GunkError("bad_request", `title must be a string of at most ${LIMITS.titleMaxLength} chars`);
  }
  return v;
}

function parseTags(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  if (
    !Array.isArray(v) ||
    v.length > LIMITS.tagsMax ||
    !v.every((t) => typeof t === "string" && t.length > 0 && t.length <= LIMITS.tagMaxLength)
  ) {
    throw new GunkError("bad_request", `tags must be at most ${LIMITS.tagsMax} non-empty strings of at most ${LIMITS.tagMaxLength} chars`);
  }
  return [...new Set(v as string[])];
}

function parseSlug(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !isValidSlug(v)) {
    throw new GunkError("bad_request", "slug must be 1-64 chars of [a-z0-9-], not starting or ending with -");
  }
  return v;
}

function parseLinkAccess(v: unknown, field: string): LinkAccess | undefined {
  if (v === undefined) return undefined;
  if (v === "none" || v === "read" || v === "write") return v;
  throw new GunkError("bad_request", `${field} must be "none", "read" or "write"`);
}

function parseTtlField(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const at = typeof v === "string" ? expiresAtFromTtl(v) : null;
  if (!at) throw new GunkError("bad_request", "ttl must look like 30m, 2h, 7d or 4w (at most 365d)");
  return at;
}
