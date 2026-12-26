// The route table (PLAN §4.2, §4.3, §5). FROZEN: changing it needs the Lead's sign-off.
//
//   /                         -> redirect /_/
//   /_ , /_/*                 trusted UI (cookie)            kind "ui"
//   /_sdk.js                  artifact SDK                   kind "sdk"
//   /_kit.css                 UI kit stylesheet (public)     kind "kit", file "css"
//   /_kit.md                  UI kit guide for agents        kind "kit", file "md"
//   /api/*                    control API (bearer | cookie)  kind "api"
//   /mcp                      MCP (bearer)                   kind "mcp"
//   /c/<cap>/…                owner capability artifact      kind "artifact"
//   /s/<id>.<secret>/…        link-token artifact            kind "artifact"
//   /install.sh               CLI installer (public)         kind "install"
//   /cli/latest.json          CLI release manifest (public)  kind "cli"
//   /cli/<version>/<file>     CLI release file (public)      kind "cli"
//
// matchRoute() takes the raw (still percent-encoded) URL pathname and does all
// decoding itself. It checks shapes only: signatures, ID tags and access are the
// handlers' job.

import { parseCapability, parseLinkToken } from "./capability";
import { CLI_FILE_RE, CLI_LATEST_KEY, CLI_VERSION_RE, cliKey } from "./cli";
import { normalizeFilePath, RESERVED_ROOT_NAMES } from "./paths";

export { RESERVED_ROOT_NAMES };

/** First path segments the Worker owns. Nothing else is served at the top level. */
export const TOP_LEVEL = {
  ui: "_",
  sdk: "_sdk.js",
  kitCss: "_kit.css",
  kitGuide: "_kit.md",
  api: "api",
  mcp: "mcp",
  cap: "c",
  link: "s",
  install: "install.sh",
  cli: "cli",
} as const;

// ---------------------------------------------------------------------------
// Route shapes

export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

/** `item` is the raw `:idOrSlug` (decoded). Resolve it with looksLikeId/verifyId or IndexDO. */
export type ApiRoute =
  | { name: "session.get" } //            GET    /api/session          who am I (owner cookie or bearer)
  | { name: "session.login" } //          POST   /api/session          { password } -> Set-Cookie
  | { name: "session.logout" } //         DELETE /api/session
  | { name: "items.create" } //           POST   /api/items
  | { name: "items.list" } //             GET    /api/items
  | { name: "item.get"; item: string } // GET    /api/items/:item
  | { name: "item.patch"; item: string } // PATCH /api/items/:item
  | { name: "item.delete"; item: string } // DELETE /api/items/:item  -> 202
  | { name: "item.share"; item: string } // POST /api/items/:item/share
  | { name: "item.open"; item: string } // POST  /api/items/:item/open
  | { name: "item.links"; item: string } // GET /api/items/:item/links
  | { name: "item.history"; item: string } // GET /api/items/:item/history
  | { name: "item.restore"; item: string } // POST /api/items/:item/restore
  | { name: "item.fork"; item: string } // POST /api/items/:item/fork    a copy owned by the caller
  | { name: "item.comments"; item: string } // GET|POST /api/items/:item/comments
  | { name: "item.comment"; item: string; thread: string } // PATCH /api/items/:item/comments/:thread
  | { name: "item.file"; item: string; path: string } // PUT|DELETE /api/items/:item/files/*path (normalized)
  | { name: "item.data"; item: string; pointer: string } // GET|PUT|PATCH|POST|DELETE /api/items/:item/data[/*ptr]
  | { name: "item.text"; item: string } // GET|PUT /api/items/:item/text
  | { name: "item.text_patch"; item: string } // POST /api/items/:item/text/patch
  | { name: "tokens.create" } //          POST   /api/tokens
  | { name: "tokens.list" } //            GET    /api/tokens
  | { name: "tokens.delete"; tokenId: string } // DELETE /api/tokens/:id
  // Users & Teams (PLAN-AUTH §4.1). "public" = no auth (login-origin check).
  | { name: "auth.providers" } //         GET    /api/auth/providers          public
  | { name: "auth.login" } //             POST   /api/auth/login              public  { email?, password }
  | { name: "auth.github" } //            GET    /api/auth/github             public  ?return&mode&invite -> 302
  | { name: "auth.github_callback" } //   GET    /api/auth/github/callback    public  -> 302
  | { name: "auth.invite" } //            POST   /api/auth/invite             public  { invite } -> preview
  | { name: "auth.register" } //          POST   /api/auth/register           public  { invite, name?, email?, password }
  | { name: "auth.device" } //            POST   /api/auth/device             public  { clientName, scope? }
  | { name: "auth.device_token" } //      POST   /api/auth/device/token       public  { deviceCode }
  | { name: "auth.device_approve" } //    POST   /api/auth/device/approve     cookie  { userCode, approve }
  | { name: "me.patch" } //               PATCH  /api/me                      { name?, email?, password? }
  | { name: "me.identity"; provider: string } // DELETE /api/me/identities/:provider
  | { name: "users.list" } //             GET    /api/users
  | { name: "user.patch"; user: string } // PATCH /api/users/:user
  | { name: "user.reset"; user: string } // POST  /api/users/:user/reset
  | { name: "invites.list" } //           GET    /api/invites
  | { name: "invites.create" } //         POST   /api/invites
  | { name: "invite.delete"; invite: string } // DELETE /api/invites/:invite
  | { name: "teams.list" } //             GET    /api/teams
  | { name: "teams.create" } //           POST   /api/teams
  | { name: "team.get"; team: string } // GET    /api/teams/:team (ID or slug)
  | { name: "team.patch"; team: string } // PATCH /api/teams/:team
  | { name: "team.member"; team: string; user: string } // PUT|DELETE /api/teams/:team/members/:user
  | { name: "settings.get" } //           GET    /api/settings
  | { name: "settings.patch" } //         PATCH  /api/settings
  // The built-in agent (PLAN-AGENT §1, §2). `item` as above; the agent is the caller's own (AgentDO by uid).
  | { name: "agent.prompt"; item: string } // POST /api/agent/items/:item/prompt   write scope
  | { name: "agent.transcript"; item: string } // GET /api/agent/items/:item/transcript
  | { name: "agent.abort"; item: string } // POST  /api/agent/items/:item/abort    write scope
  | { name: "agent.ws" } //               GET    /api/agent/ws                     WebSocket upgrade: watch conversations
  | { name: "agent.signal" } //           POST   /api/agent/signal                 answer a parked tool (§4)
  | { name: "agent.key" } //              GET|PUT|DELETE /api/agent/key            the caller's own key
  | { name: "settings.agent" }; //        GET|PUT|PATCH|DELETE /api/settings/agent  admin: the org key and agent settings

export type ApiRouteName = ApiRoute["name"];

/** Methods each API route accepts (HEAD is accepted wherever GET is). */
export const API_METHODS: Record<ApiRouteName, readonly HttpMethod[]> = {
  "session.get": ["GET"],
  "session.login": ["POST"],
  "session.logout": ["DELETE"],
  "items.create": ["POST"],
  "items.list": ["GET"],
  "item.get": ["GET"],
  "item.patch": ["PATCH"],
  "item.delete": ["DELETE"],
  "item.share": ["POST"],
  "item.open": ["POST"],
  "item.links": ["GET"],
  "item.history": ["GET"],
  "item.restore": ["POST"],
  "item.fork": ["POST"],
  "item.comments": ["GET", "POST"],
  "item.comment": ["PATCH"],
  "item.file": ["PUT", "DELETE"],
  "item.data": ["GET", "PUT", "PATCH", "POST", "DELETE"],
  "item.text": ["GET", "PUT"],
  "item.text_patch": ["POST"],
  "tokens.create": ["POST"],
  "tokens.list": ["GET"],
  "tokens.delete": ["DELETE"],
  "auth.providers": ["GET"],
  "auth.login": ["POST"],
  "auth.github": ["GET"],
  "auth.github_callback": ["GET"],
  "auth.invite": ["POST"],
  "auth.register": ["POST"],
  "auth.device": ["POST"],
  "auth.device_token": ["POST"],
  "auth.device_approve": ["POST"],
  "me.patch": ["PATCH"],
  "me.identity": ["DELETE"],
  "users.list": ["GET"],
  "user.patch": ["PATCH"],
  "user.reset": ["POST"],
  "invites.list": ["GET"],
  "invites.create": ["POST"],
  "invite.delete": ["DELETE"],
  "teams.list": ["GET"],
  "teams.create": ["POST"],
  "team.get": ["GET"],
  "team.patch": ["PATCH"],
  "team.member": ["PUT", "DELETE"],
  "settings.get": ["GET"],
  "settings.patch": ["PATCH"],
  "agent.prompt": ["POST"],
  "agent.transcript": ["GET"],
  "agent.abort": ["POST"],
  "agent.ws": ["GET"],
  "agent.signal": ["POST"],
  "agent.key": ["GET", "PUT", "DELETE"],
  "settings.agent": ["GET", "PUT", "PATCH", "DELETE"],
};

/** API routes that need no authentication (PLAN-AUTH §4.1); POSTs still get the login-origin check. */
export const PUBLIC_API_ROUTES: ReadonlySet<ApiRouteName> = new Set<ApiRouteName>([
  "auth.providers",
  "auth.login",
  "auth.github",
  "auth.github_callback",
  "auth.invite",
  "auth.register",
  "auth.device",
  "auth.device_token",
]);

/** How an artifact request authenticates. Neither is verified by the matcher. */
export type ArtifactAuth =
  | { kind: "cap"; cap: string }
  | { kind: "link"; token: string; id: string; secret: string };

/** What an artifact request addresses, relative to its item root. */
export type ArtifactTarget =
  | { kind: "index" } //                         <root>/
  | { kind: "meta" } //                          <root>/_meta
  | { kind: "data"; pointer: string } //         <root>/_data[/*ptr]
  | { kind: "text" } //                          <root>/_text
  | { kind: "text_patch" } //                    <root>/_text/patch
  | { kind: "ws" } //                            <root>/_ws   (JSON protocol)
  | { kind: "yjs" } //                           <root>/_yjs  (y-websocket)
  | { kind: "manifest" } //                      <root>/_manifest  web app manifest (home screen)
  | { kind: "icon"; size: AppIconSize; maskable: boolean } // <root>/_icon/<size>[-maskable]
  | { kind: "file"; path: string } //            <root>/<path>; "<dir>/" means "<dir>/index.html"
  | { kind: "bad_path"; reason: string } //      a file path normalizeFilePath rejected -> 400
  | { kind: "not_found" }; //                    e.g. <root>/_meta/x -> 404

export type ArtifactTargetKind = ArtifactTarget["kind"];

/** Home-screen icon sizes served at `<root>/_icon/<size>`: apple-touch-icon, manifest 192 and 512, and "any" (scalable). */
export const APP_ICON_SIZES = [180, 192, 512, "any"] as const;
export type AppIconSize = (typeof APP_ICON_SIZES)[number];

/** Methods each artifact target accepts, besides OPTIONS (CORS preflight, always allowed). */
export const ARTIFACT_METHODS: Record<ArtifactTargetKind, readonly HttpMethod[]> = {
  index: ["GET", "HEAD"],
  meta: ["GET", "HEAD"],
  data: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
  text: ["GET", "HEAD", "PUT"],
  text_patch: ["POST"],
  ws: ["GET"],
  yjs: ["GET"],
  manifest: ["GET", "HEAD"],
  icon: ["GET", "HEAD"],
  file: ["GET", "HEAD"],
  bad_path: ["GET", "HEAD"],
  not_found: ["GET", "HEAD"],
};

export type Route =
  | { kind: "redirect"; location: string; status: 301 | 302 }
  | { kind: "ui"; path: string } //                 /_/<path> (path has no leading "/")
  | { kind: "sdk" }
  /** The UI kit (@gunk/kit): its stylesheet or its guide, public like the SDK. */
  | { kind: "kit"; file: "css" | "md" }
  | { kind: "mcp" }
  | { kind: "install" }
  /** A CLI release file. `key` is its R2 key, under `cli/` (see cli.ts); the names in it are already validated. */
  | { kind: "cli"; key: string }
  | { kind: "api"; route: ApiRoute }
  | {
      kind: "artifact";
      auth: ArtifactAuth;
      /** "/c/<cap>" or "/s/<token>", raw, no trailing slash. The SDK finds it as the first two segments. */
      root: string;
      target: ArtifactTarget;
    }
  | { kind: "method_not_allowed"; allow: readonly HttpMethod[] }
  | { kind: "bad_request"; reason: string }
  | { kind: "not_found" };

// ---------------------------------------------------------------------------
// Matcher

/**
 * Matches a request. `pathname` is `new URL(request.url).pathname`, undecoded.
 * API routes are method-checked here; artifact routes are not (use
 * ARTIFACT_METHODS in the handler, after answering OPTIONS).
 */
export function matchRoute(method: string, pathname: string): Route {
  const m = method.toUpperCase();
  if (!pathname.startsWith("/")) return { kind: "not_found" };
  const raw = pathname.slice(1).split("/");
  const head = raw[0]!;

  switch (head) {
    case "":
      return raw.length === 1 ? { kind: "redirect", location: "/_/", status: 302 } : { kind: "not_found" };
    case TOP_LEVEL.ui:
      if (raw.length === 1) return { kind: "redirect", location: "/_/", status: 301 };
      return { kind: "ui", path: raw.slice(1).join("/") };
    case TOP_LEVEL.sdk:
      return raw.length === 1 ? { kind: "sdk" } : { kind: "not_found" };
    case TOP_LEVEL.kitCss:
      return raw.length === 1 ? { kind: "kit", file: "css" } : { kind: "not_found" };
    case TOP_LEVEL.kitGuide:
      return raw.length === 1 ? { kind: "kit", file: "md" } : { kind: "not_found" };
    case TOP_LEVEL.mcp:
      return raw.length === 1 ? { kind: "mcp" } : { kind: "not_found" };
    case TOP_LEVEL.install:
      return raw.length === 1 ? getOnly(m, { kind: "install" }) : { kind: "not_found" };
    case TOP_LEVEL.cli:
      return matchCli(m, raw.slice(1));
    case TOP_LEVEL.api:
      return matchApi(m, raw.slice(1));
    case TOP_LEVEL.cap:
    case TOP_LEVEL.link:
      return matchArtifact(head, raw.slice(1));
    default:
      return { kind: "not_found" };
  }
}

/** GET and HEAD only. */
function getOnly(m: string, route: Route): Route {
  return m === "GET" || m === "HEAD" ? route : { kind: "method_not_allowed", allow: ["GET", "HEAD"] };
}

/**
 * /cli/latest.json and /cli/<version>/<file>. Segments are matched raw, never
 * decoded: a version is semver and a file is `manifest.json` or
 * `gunk-<os>-<arch>`, so "%2F", "..", "." and empty segments are all 404.
 */
function matchCli(m: string, seg: string[]): Route {
  if (seg.length === 1 && seg[0] === "latest.json") return getOnly(m, { kind: "cli", key: CLI_LATEST_KEY });
  const [version, file] = seg;
  if (seg.length === 2 && version && file && CLI_VERSION_RE.test(version) && CLI_FILE_RE.test(file)) {
    return getOnly(m, { kind: "cli", key: cliKey(version, file) });
  }
  return { kind: "not_found" };
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Decodes the rest of a path into a JSON pointer: [] -> "", ["a","b"] -> "/a/b". A lone trailing "/" means the root. */
function pointerFrom(rest: string[]): string | null {
  if (rest.length === 0 || (rest.length === 1 && rest[0] === "")) return "";
  const p = decode("/" + rest.join("/"));
  return p;
}

function withMethods(m: string, route: ApiRoute): Route {
  const allow = API_METHODS[route.name];
  const effective = m === "HEAD" ? "GET" : m;
  if (!allow.includes(effective as HttpMethod)) return { kind: "method_not_allowed", allow };
  return { kind: "api", route };
}

function matchApi(m: string, seg: string[]): Route {
  const [a, b, c, ...rest] = seg;
  if (a === "session" && seg.length === 1) {
    if (m === "GET" || m === "HEAD") return { kind: "api", route: { name: "session.get" } };
    if (m === "POST") return { kind: "api", route: { name: "session.login" } };
    if (m === "DELETE") return { kind: "api", route: { name: "session.logout" } };
    return { kind: "method_not_allowed", allow: ["GET", "POST", "DELETE"] };
  }

  if (a === "tokens") {
    if (seg.length === 1) {
      if (m === "GET" || m === "HEAD") return { kind: "api", route: { name: "tokens.list" } };
      if (m === "POST") return { kind: "api", route: { name: "tokens.create" } };
      return { kind: "method_not_allowed", allow: ["GET", "POST"] };
    }
    if (seg.length === 2 && b) {
      const tokenId = decode(b);
      if (tokenId === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      return withMethods(m, { name: "tokens.delete", tokenId });
    }
    return { kind: "not_found" };
  }

  switch (a) {
    case "auth":
      return matchAuth(m, seg.slice(1));
    case "me":
      if (seg.length === 1) return withMethods(m, { name: "me.patch" });
      if (seg.length === 3 && b === "identities" && c) {
        const provider = decode(c);
        if (provider === null) return { kind: "bad_request", reason: "bad percent-encoding" };
        return withMethods(m, { name: "me.identity", provider });
      }
      return { kind: "not_found" };
    case "settings":
      if (seg.length === 2 && b === "agent") return withMethods(m, { name: "settings.agent" });
      return seg.length === 1 ? byMethod(m, { GET: { name: "settings.get" }, PATCH: { name: "settings.patch" } }) : { kind: "not_found" };
    case "agent":
      return matchAgent(m, seg.slice(1));
    case "users": {
      if (seg.length === 1) return withMethods(m, { name: "users.list" });
      const user = b ? decode(b) : null;
      if (b && user === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      if (!user) return { kind: "not_found" };
      if (seg.length === 2) return withMethods(m, { name: "user.patch", user });
      if (seg.length === 3 && c === "reset") return withMethods(m, { name: "user.reset", user });
      return { kind: "not_found" };
    }
    case "invites": {
      if (seg.length === 1) return byMethod(m, { GET: { name: "invites.list" }, POST: { name: "invites.create" } });
      const invite = b ? decode(b) : null;
      if (b && invite === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      return seg.length === 2 && invite ? withMethods(m, { name: "invite.delete", invite }) : { kind: "not_found" };
    }
    case "teams": {
      if (seg.length === 1) return byMethod(m, { GET: { name: "teams.list" }, POST: { name: "teams.create" } });
      const team = b ? decode(b) : null;
      if (b && team === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      if (!team) return { kind: "not_found" };
      if (seg.length === 2) return byMethod(m, { GET: { name: "team.get", team }, PATCH: { name: "team.patch", team } });
      if (seg.length === 4 && c === "members" && rest[0]) {
        const user = decode(rest[0]);
        if (user === null) return { kind: "bad_request", reason: "bad percent-encoding" };
        return withMethods(m, { name: "team.member", team, user });
      }
      return { kind: "not_found" };
    }
  }

  if (a !== "items") return { kind: "not_found" };
  if (seg.length === 1) {
    if (m === "GET" || m === "HEAD") return { kind: "api", route: { name: "items.list" } };
    if (m === "POST") return { kind: "api", route: { name: "items.create" } };
    return { kind: "method_not_allowed", allow: ["GET", "POST"] };
  }
  if (!b) return { kind: "not_found" };
  const item = decode(b);
  if (item === null) return { kind: "bad_request", reason: "bad percent-encoding" };

  if (seg.length === 2) {
    if (m === "GET" || m === "HEAD") return { kind: "api", route: { name: "item.get", item } };
    if (m === "PATCH") return { kind: "api", route: { name: "item.patch", item } };
    if (m === "DELETE") return { kind: "api", route: { name: "item.delete", item } };
    return { kind: "method_not_allowed", allow: ["GET", "PATCH", "DELETE"] };
  }

  switch (c) {
    case "share":
    case "open":
    case "links":
    case "history":
    case "restore":
    case "fork":
      return rest.length === 0 ? withMethods(m, { name: `item.${c}`, item }) : { kind: "not_found" };
    case "comments": {
      if (rest.length === 0) return withMethods(m, { name: "item.comments", item });
      const thread = rest.length === 1 ? decode(rest[0]!) : null;
      return thread ? withMethods(m, { name: "item.comment", item, thread }) : { kind: "not_found" };
    }
    case "text":
      if (rest.length === 0) return withMethods(m, { name: "item.text", item });
      if (rest.length === 1 && rest[0] === "patch") return withMethods(m, { name: "item.text_patch", item });
      return { kind: "not_found" };
    case "data": {
      const pointer = pointerFrom(rest);
      if (pointer === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      return withMethods(m, { name: "item.data", item, pointer });
    }
    case "files": {
      const decoded = decodeSegments(rest);
      if (decoded === null) return { kind: "bad_request", reason: "bad percent-encoding" };
      const r = normalizeFilePath(decoded);
      if (!r.ok) return { kind: "bad_request", reason: r.reason };
      return withMethods(m, { name: "item.file", item, path: r.path });
    }
    default:
      return { kind: "not_found" };
  }
}

/** One route per method on the same path (HEAD as GET). */
function byMethod(m: string, routes: Partial<Record<HttpMethod, ApiRoute>>): Route {
  const route = routes[(m === "HEAD" ? "GET" : m) as HttpMethod];
  if (route) return { kind: "api", route };
  return { kind: "method_not_allowed", allow: Object.keys(routes) as HttpMethod[] };
}

/** /api/agent/… (PLAN-AGENT §2). */
function matchAgent(m: string, seg: string[]): Route {
  const [a, b, c] = seg;
  if (seg.length === 1 && a === "ws") return withMethods(m, { name: "agent.ws" });
  if (seg.length === 1 && a === "signal") return withMethods(m, { name: "agent.signal" });
  if (seg.length === 1 && a === "key") return withMethods(m, { name: "agent.key" });
  if (seg.length === 3 && a === "items" && b) {
    const item = decode(b);
    if (item === null) return { kind: "bad_request", reason: "bad percent-encoding" };
    if (!item) return { kind: "not_found" };
    if (c === "prompt") return withMethods(m, { name: "agent.prompt", item });
    if (c === "transcript") return withMethods(m, { name: "agent.transcript", item });
    if (c === "abort") return withMethods(m, { name: "agent.abort", item });
  }
  return { kind: "not_found" };
}

/** /api/auth/… (PLAN-AUTH §4.1). No dynamic segments. */
function matchAuth(m: string, seg: string[]): Route {
  const name = AUTH_PATHS.get(seg.join("/"));
  // Every auth route name carries no params, so `{ name }` is the whole route.
  return name ? withMethods(m, { name } as ApiRoute) : { kind: "not_found" };
}

const AUTH_PATHS = new Map<string, ApiRouteName>([
  ["providers", "auth.providers"],
  ["login", "auth.login"],
  ["github", "auth.github"],
  ["github/callback", "auth.github_callback"],
  ["invite", "auth.invite"],
  ["register", "auth.register"],
  ["device", "auth.device"],
  ["device/token", "auth.device_token"],
  ["device/approve", "auth.device_approve"],
]);

function decodeSegments(seg: string[]): string | null {
  const out: string[] = [];
  for (const s of seg) {
    const d = decode(s);
    if (d === null) return null;
    out.push(d);
  }
  return out.join("/");
}

function matchArtifact(prefix: "c" | "s", seg: string[]): Route {
  const credRaw = seg[0];
  if (!credRaw) return { kind: "not_found" };
  // Credentials are base64url/ID characters and "." only, so they never need decoding.
  let auth: ArtifactAuth;
  if (prefix === "c") {
    if (!parseCapability(credRaw)) return { kind: "not_found" };
    auth = { kind: "cap", cap: credRaw };
  } else {
    const t = parseLinkToken(credRaw);
    if (!t) return { kind: "not_found" };
    auth = { kind: "link", token: credRaw, ...t };
  }
  const root = `/${prefix}/${credRaw}`;
  if (seg.length === 1) return { kind: "redirect", location: `${root}/`, status: 301 };
  return { kind: "artifact", auth, root, target: matchArtifactTarget(seg.slice(1)) };
}

/** `rest` is the path below the item root, split on "/", still encoded. `[""]` is the root itself. */
export function matchArtifactTarget(rest: string[]): ArtifactTarget {
  const [first, ...more] = rest;
  if (rest.length === 1 && first === "") return { kind: "index" };
  const name = first === undefined ? null : decode(first);
  if (name === null) return { kind: "bad_path", reason: "bad percent-encoding" };
  switch (name) {
    case "_meta":
      return more.length === 0 ? { kind: "meta" } : { kind: "not_found" };
    case "_ws":
      return more.length === 0 ? { kind: "ws" } : { kind: "not_found" };
    case "_yjs":
      return more.length === 0 ? { kind: "yjs" } : { kind: "not_found" };
    case "_manifest":
      return more.length === 0 ? { kind: "manifest" } : { kind: "not_found" };
    case "_icon": {
      const m = more.length === 1 ? /^(\d+|any)(-maskable)?$/.exec(more[0]!) : null;
      const size = m && APP_ICON_SIZES.find((s) => String(s) === m[1]);
      return m && size ? { kind: "icon", size, maskable: m[2] !== undefined } : { kind: "not_found" };
    }
    case "_text":
      if (more.length === 0) return { kind: "text" };
      if (more.length === 1 && more[0] === "patch") return { kind: "text_patch" };
      return { kind: "not_found" };
    case "_data": {
      const pointer = pointerFrom(more);
      return pointer === null ? { kind: "bad_path", reason: "bad percent-encoding" } : { kind: "data", pointer };
    }
  }
  const segs = rest[rest.length - 1] === "" ? [...rest.slice(0, -1), "index.html"] : rest;
  const decoded = decodeSegments(segs);
  if (decoded === null) return { kind: "bad_path", reason: "bad percent-encoding" };
  const r = normalizeFilePath(decoded);
  return r.ok ? { kind: "file", path: r.path } : { kind: "bad_path", reason: r.reason };
}

// ---------------------------------------------------------------------------
// Builders

export function capRoot(cap: string): string {
  return `/c/${cap}`;
}

export function linkRoot(token: string): string {
  return `/s/${token}`;
}

/** The item root of an artifact page, from `location.pathname` (first two segments), as `_sdk.js` finds it. */
export function itemRootOf(pathname: string): string | null {
  const m = /^\/([cs])\/([^/]+)(?:\/|$)/.exec(pathname);
  return m ? `/${m[1]}/${m[2]}` : null;
}
