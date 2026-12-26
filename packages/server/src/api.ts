// The control API, /api/* (PLAN §5.1, PLAN-AUTH §4.1). Bearer token, or the
// session cookie with same-origin checks. Responses are JSON and
// `Cache-Control: private, no-store`. Sign-in routes are in api-auth.ts and
// oauth.ts, people and org administration in api-admin.ts; items are here.
//
// Item response shapes (for the CLI, MCP and web lanes):
//   POST   /api/items                201 { item: OwnerItemMeta, viewUrl, editUrl }
//          { title?, body?, data?, slug?, tags?, linkAccess?, pinned?, ttl?,
//            team? (ID or slug; also teamId), teamAccess?, orgAccess? }
//   GET    /api/items                { items: ListRow[], cursor }
//          ?q&tag&linkAccess&pinned&limit&cursor&scope=visible|mine|team|org|all&team
//   GET    /api/items/:item          { item, access, files, textRev, dataRev, body, data }   (?body=0, ?data=0 to skip)
//   PATCH  /api/items/:item          { item }
//   DELETE /api/items/:item          202 { deletingAt }
//   POST   /api/items/:item/share    { item, viewUrl, editUrl }   (a URL is null while that link is inactive)
//          { linkAccess?, rotate?, ownerId? (a user, or null: the team), team?|teamId?, teamAccess?, orgAccess? }
//   POST   /api/items/:item/open     { url, expiresAt, role }   (ro tokens: role "read" only)
//   GET    /api/items/:item/history  HistoryEntry[]
//   POST   /api/items/:item/restore  { textRev, dataRev }
//   POST   /api/items/:item/fork     201 like POST /api/items (fork.ts)
//          { title?, tags?, slug?, linkAccess?, pinned?, ttl?, team?, teamAccess?, orgAccess? }
//   GET|POST /api/items/:item/comments, PATCH …/comments/:thread   comments-api.ts
//   PUT    /api/items/:item/files/*  { file: FileEntry, summary }
//   DELETE /api/items/:item/files/*  { deleted, summary }
//   …/data[/*ptr], …/text, …/text/patch   proxied to ItemDO.fetch (same semantics as <root>/_data, _text)
//
// Attribution: "user:<uid>" (sessions, user tokens) with the user's name,
// "token:<name>" (team tokens, tokens from before PLAN-AUTH), or
// "token:bootstrap". Clients may add `Gunk-Harness` and `Gunk-Thread` headers.

import {
  type ApiRoute,
  type Caller,
  capRoot,
  type CapabilityRole,
  type CreateItemInput,
  isJson,
  isValidSlug,
  type Json,
  LIMITS,
  linkRoot,
  type ListQuery,
  looksLikeId,
  type MemberAccess,
  type MetaPatch,
  mintId,
  rpcErrorResponse,
  type ShareTokens,
  GunkError,
  verifyId,
  setItemFetchContext,
  type ItemFetchTarget,
  isUserId,
  type ItemDORpc,
  type Principal,
  type ShareInput,
} from "@gunk/shared";
import { handleAgent } from "./agent-api";
import { handleAgentKeys } from "./agent-keys-api";
import { handleComments } from "./comments-api";
import { parseIcon } from "./document-icon";
import { forkItem } from "./fork";
import { itemLinks } from "./api-links";
import { handleAdmin, liveTeam } from "./api-admin";
import {
  deviceApprove,
  deviceStart,
  deviceToken,
  invitePreview,
  login,
  meUnlink,
  mePatch,
  providers,
  register,
  sessionGet,
  sessionLogout,
} from "./api-auth";
import { type Ctx, indexStub, itemStub, json, readJsonObject, unwrap } from "./context";
import { deleteFile, putFile } from "./files";
import { withPrivateCache } from "./headers";
import { mintCapability } from "./open";
import { expiresAtField, oneOf, optionalOneOf, parseLinkAccess, parseMemberAccess, parseTtlField, teamRefField } from "./fields";
import { maxJsonBodyBytes } from "./limits";
import { githubCallback, githubStart } from "./oauth";
import { actsAsAdmin, authenticate, type Authed, grantOf, viewerOf } from "./principals";

const LIST_SCOPES = ["visible", "mine", "team", "org", "all"] as const satisfies readonly NonNullable<ListQuery["scope"]>[];
const ROTATE = ["view", "edit", "both"] as const satisfies readonly NonNullable<ShareInput["rotate"]>[];
const CAP_ROLES = ["read", "write"] as const satisfies readonly CapabilityRole[];

export async function handleApi(route: ApiRoute, c: Ctx): Promise<Response> {
  switch (route.name) {
    case "auth.providers":
      return providers(c);
    case "auth.login":
    case "session.login":
      return login(c);
    case "auth.github":
      return githubStart(c);
    case "auth.github_callback":
      return githubCallback(c);
    case "auth.invite":
      return invitePreview(c);
    case "auth.register":
      return register(c);
    case "auth.device":
      return deviceStart(c);
    case "auth.device_token":
      return deviceToken(c);
    case "session.get":
      return sessionGet(c);
    case "session.logout":
      return sessionLogout(c);
  }

  const a = await authenticate(c);
  const { p } = a;
  // ro tokens may only read; POST …/open is a read when it mints a read capability (openItem checks
  // the role). Device approval refuses every token (deviceApprove), with its own message.
  const reads =
    c.request.method === "GET" || c.request.method === "HEAD" || route.name === "item.open" || route.name === "auth.device_approve";
  if (!reads && p.scope === "ro") throw new GunkError("read_only", "this token is read-only");

  switch (route.name) {
    case "auth.device_approve":
      return deviceApprove(c, a);
    case "me.patch":
      return mePatch(c, a);
    case "me.identity":
      return meUnlink(c, a, route.provider);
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
    case "tokens.create":
    case "tokens.list":
    case "tokens.delete":
      return handleAdmin(route, c, a);
    case "items.create":
      return createItem(c, a);
    case "items.list":
      return listItems(c, a);
    case "agent.prompt":
    case "agent.transcript":
    case "agent.abort":
    case "agent.ws":
    case "agent.signal":
      return handleAgent(route, c, a);
    case "agent.key":
    case "settings.agent":
      return handleAgentKeys(route, c, a);
  }

  const id = await resolveItem(c, route.item);
  const item = itemStub(c.env, id);
  const caller: Caller = { grant: grantOf(p), by: a.by };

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
    case "item.share":
      return shareItem(c, item, caller, a);
    case "item.open":
      return openItem(c, id, caller, a);
    case "item.links":
      unwrap(await item.authorize(caller.grant));
      return json(await itemLinks(c, id, viewerOf(p), caller.grant));
    case "item.history":
      return json(unwrap(await item.listHistory(caller)));
    case "item.fork":
      return forkItem(c, a, id, caller);
    case "item.restore": {
      const b = await readJsonObject(c.request);
      if (typeof b.historyId !== "string" || !b.historyId) throw new GunkError("bad_request", "historyId is required");
      return json(unwrap(await item.restore(caller, b.historyId)));
    }
    case "item.comments":
    case "item.comment":
      return handleComments(route, c.request, item, caller);
    case "item.file":
      return withPrivateCache(
        c.request.method === "PUT"
          ? await putFile({ request: c.request, bucket: c.env.FILES, item, id, path: route.path, caller, maxBytes: c.limits.fileBytes })
          : await deleteFile({ request: c.request, bucket: c.env.FILES, item, id, path: route.path, caller }),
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

async function createItem(c: Ctx, a: Authed): Promise<Response> {
  const b = await readJsonObject(c.request, maxJsonBodyBytes(c.limits));
  const fields = await newItemFields(c, a.p, b, { title: "Untitled", tags: [] });
  if (b.body !== undefined && typeof b.body !== "string") throw new GunkError("bad_request", "body must be a string");
  if (b.data !== undefined && !isJson(b.data)) throw new GunkError("bad_request", "data must be JSON");
  const input: CreateItemInput = {
    id: await mintId(await c.key()),
    ...fields,
    by: a.by,
    ...(b.body !== undefined ? { body: b.body as string } : {}),
    ...(b.data !== undefined ? { data: b.data as Json } : {}),
  };
  return createMinted(c, input);
}

/**
 * The fields of a new item a caller chooses (items.create, item.fork): title,
 * tags, slug, link access, pin or ttl, owner, team and member access.
 */
export async function newItemFields(
  c: Ctx,
  p: Principal,
  b: Record<string, unknown>,
  defaults: { title: string; tags: string[]; orgAccess?: MemberAccess },
): Promise<Omit<CreateItemInput, "id" | "by">> {
  const access = await createAccess(c, p, b, defaults.orgAccess);
  const title = parseTitle(b.title) ?? defaults.title;
  const tags = parseTags(b.tags) ?? defaults.tags;
  const slug = parseSlug(b.slug) ?? null;
  const linkAccess = parseLinkAccess(b.linkAccess, "linkAccess") ?? "none";
  if (b.pinned !== undefined && typeof b.pinned !== "boolean") throw new GunkError("bad_request", "pinned must be a boolean");
  const pinned = b.pinned === true;
  const expiresAt = expiresAtField(b.ttl);
  if (pinned && expiresAt) throw new GunkError("bad_request", "an item can't be pinned and have a ttl");
  return { title, slug, tags, linkAccess, ...access, pinned, expiresAt };
}

/**
 * Creates the item `input.id` (minted by the caller): claims its slug, then
 * ItemDO.create. On failure releases the slug and runs `undo` before answering.
 * 201 { item, viewUrl, editUrl }.
 */
export async function createMinted(c: Ctx, input: CreateItemInput, undo: () => Promise<void> = async () => {}): Promise<Response> {
  const { id, slug } = input;
  const index = indexStub(c.env);
  let claimed = false;
  const cleanup = async () => {
    if (claimed) await index.releaseSlug(slug!, id).catch(() => {});
    await undo().catch(() => {});
  };
  try {
    if (slug) {
      unwrap(await index.claimSlug(slug, id));
      claimed = true;
    }
    const r = await itemStub(c.env, id).create(input);
    if (r.ok) return json({ item: r.value.meta, ...shareUrls(c, r.value.tokens) }, 201);
    await cleanup();
    return rpcErrorResponse(r.error);
  } catch (e) {
    c.exec.waitUntil(cleanup());
    throw e;
  }
}

/**
 * Who owns a new item and who else gets it (PLAN-AUTH §4.1). A team token
 * always creates team-owned items in its team; a user owns what they create,
 * optionally filed in a team they belong to (admins: any team). Defaults:
 * teamAccess "write" with a team ("none" without), orgAccess from the
 * settings (or `defaultOrgAccess`). ItemDO refuses what breaks the ownership
 * rules (ownershipProblem).
 */
async function createAccess(
  c: Ctx,
  p: Principal,
  b: Record<string, unknown>,
  defaultOrgAccess?: MemberAccess,
): Promise<Pick<CreateItemInput, "ownerId" | "teamId" | "teamAccess" | "orgAccess">> {
  const teamRef = teamRefField(b);
  const teamAccess = parseMemberAccess(b.teamAccess, "teamAccess");
  const orgAccess =
    parseMemberAccess(b.orgAccess, "orgAccess") ?? defaultOrgAccess ?? (await indexStub(c.env).getSettings()).defaultOrgAccess;
  let teamId: string | null = null;
  if (p.uid === null) {
    // A team service token: its one team, while it is live (checked fresh, not from the token cache).
    teamId = Object.keys(p.teams)[0]!;
    const team = await liveTeam(c, teamRef ?? teamId);
    if (team.id !== teamId) throw new GunkError("forbidden", "a team token creates items in its own team only");
    // Its items are team-owned: with no team access nobody but an admin could reach them.
    if (teamAccess === "none") throw new GunkError("bad_request", 'a team token\'s items need teamAccess "read" or "write"');
  } else if (teamRef) {
    const team = await liveTeam(c, teamRef);
    if (!p.teams[team.id] && !actsAsAdmin(p)) throw new GunkError("forbidden", "you're not a member of that team");
    teamId = team.id;
  }
  return { ownerId: p.uid, teamId, teamAccess: teamAccess ?? (teamId === null ? "none" : "write"), orgAccess };
}

async function listItems(c: Ctx, a: Authed): Promise<Response> {
  const q = c.url.searchParams;
  const query: ListQuery = {};
  const s = q.get("q");
  if (s) query.q = s.slice(0, 200);
  const tag = q.get("tag");
  if (tag) query.tag = tag;
  const la = q.get("linkAccess");
  if (la) query.linkAccess = parseLinkAccess(la, "linkAccess")!;
  for (const key of ["pinned", "hasIndexHtml"] as const) {
    const value = q.get(key);
    if (value === null) continue;
    if (value !== "true" && value !== "false") throw new GunkError("bad_request", `${key} must be true or false`);
    query[key] = value === "true";
  }
  const scope = q.get("scope");
  if (scope !== null) {
    query.scope = oneOf(scope, LIST_SCOPES, "scope");
    if (query.scope === "all" && !actsAsAdmin(a.p)) throw new GunkError("forbidden", "only admins can list every item");
  }
  const team = q.get("team");
  if (team) query.team = team;
  const limit = q.get("limit");
  if (limit !== null) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new GunkError("bad_request", "limit must be 1-200");
    query.limit = n;
  }
  const cursor = q.get("cursor");
  if (cursor) query.cursor = cursor;
  return json(await indexStub(c.env).list(query, viewerOf(a.p)));
}

/**
 * POST /api/items/:item/share: links, rotation, owner, team, team and org
 * access, as one change (PLAN-AUTH §4.1). ItemDO checks the caller manages the
 * item; here, that the user and team exist, and that the caller may move the
 * item into that team.
 */
async function shareItem(c: Ctx, item: ItemDORpc, caller: Caller, a: Authed): Promise<Response> {
  const { p } = a;
  const b = await readJsonObject(c.request);
  const input: ShareInput = {};
  const linkAccess = parseLinkAccess(b.linkAccess, "linkAccess");
  if (linkAccess) input.linkAccess = linkAccess;
  const rotate = optionalOneOf(b.rotate, ROTATE, "rotate");
  if (rotate) input.rotate = rotate;
  const teamAccess = parseMemberAccess(b.teamAccess, "teamAccess");
  if (teamAccess) input.teamAccess = teamAccess;
  const orgAccess = parseMemberAccess(b.orgAccess, "orgAccess");
  if (orgAccess) input.orgAccess = orgAccess;
  const teamRef = teamRefField(b);
  if (teamRef === null) input.teamId = null;
  else if (teamRef !== undefined) {
    const team = await liveTeam(c, teamRef);
    if (!p.teams[team.id] && !actsAsAdmin(p)) throw new GunkError("forbidden", "you can only move items into teams you belong to");
    input.teamId = team.id;
  }
  if (b.ownerId === null) input.ownerId = null;
  else if (b.ownerId !== undefined) {
    if (typeof b.ownerId !== "string") throw new GunkError("bad_request", "ownerId must be a user ID, or null for the team");
    const owner = isUserId(b.ownerId) ? await c.state.principals.get(b.ownerId, () => indexStub(c.env), { fresh: true }) : null;
    if (!owner) throw new GunkError("bad_request", "ownerId must be an active user");
    input.ownerId = b.ownerId;
  }
  if (Object.keys(input).length === 0) throw new GunkError("bad_request", "nothing to change");
  const r = unwrap(await item.share(caller, input));
  return json({ item: r.meta, ...shareUrls(c, r.tokens) });
}

async function patchItem(c: Ctx, id: string, caller: Caller): Promise<Response> {
  const b = await readJsonObject(c.request);
  const patch: MetaPatch = {};
  const title = parseTitle(b.title);
  if (title !== undefined) patch.title = title;
  if (b.icon !== undefined) patch.icon = parseIcon(b.icon);
  const tags = parseTags(b.tags);
  if (tags !== undefined) patch.tags = tags;
  if (b.pinned !== undefined) {
    if (typeof b.pinned !== "boolean") throw new GunkError("bad_request", "pinned must be a boolean");
    patch.pinned = b.pinned;
  }
  if (b.ttl !== undefined) {
    if (b.pinned === true && b.ttl !== null) throw new GunkError("bad_request", "an item can't be pinned and have a ttl");
    patch.expiresAt = expiresAtField(b.ttl);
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
    return rpcErrorResponse(r.error);
  }
  if (before.slug) await index.releaseSlug(before.slug, id).catch(() => {});
  return json({ item: r.value });
}

async function openItem(c: Ctx, id: string, caller: Caller, a: Authed): Promise<Response> {
  const { p } = a;
  const b = await readJsonObject(c.request);
  const canWrite = p.scope !== "ro";
  const role: CapabilityRole = optionalOneOf(b.role, CAP_ROLES, "role") ?? (canWrite ? "write" : "read");
  if (role === "write" && !canWrite) throw new GunkError("read_only", "a read-only token can only open read capabilities");
  const asked = parseTtlField(b.ttl, LIMITS.ownerCapMaxTtlMs) ?? LIMITS.ownerCapTtlMs;
  if (p.uid === null) throw new GunkError("forbidden", "a team token can't open capabilities");
  const item = itemStub(c.env, id);
  const opened = unwrap(await item.openCapability(caller, role));
  const { cap, expiresAt } = await mintCapability(c, id, p.uid, opened, asked);
  return json({ url: `${c.origin}${capRoot(cap)}/`, expiresAt: new Date(expiresAt).toISOString(), role });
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
