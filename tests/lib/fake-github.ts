// A fake GitHub for the e2e tests (PLAN-AUTH §2.3, §7): the OAuth web flow
// with PKCE, and the three API calls the server makes. Point the server at it
// with `GITHUB_BASE_URL` and `GITHUB_API_URL` (both its URL; see `vars`).
//
//   GET  /login/oauth/authorize       302 back to redirect_uri with ?code&state, as the current user
//   POST /login/oauth/access_token    code (+ code_verifier) -> { access_token }, JSON or form-encoded
//   GET  /user                        { id, login, name, email }
//   GET  /user/emails                 [{ email, verified, primary, visibility }]   needs scope user:email
//   GET  /user/memberships/orgs/:org  { state, role, organization }                needs scope read:org
//
// API paths also answer under /api/v3 (GitHub Enterprise Server's prefix).
//
// Who "signs in" at the authorize step: `?login=<login>` on the authorize URL
// (a test following redirects by hand can add it), else the user picked with
// `as(login)`, else access_denied. Tests in another process (Playwright)
// program it over HTTP with `fakeGithubClient(url)`, which uses fetch only, so
// it runs under Node too. `startFakeGithub` needs Bun.

export type FakeEmail = { email: string; verified: boolean; primary?: boolean };

export type FakeUser = {
  /** GitHub's numeric user ID (the identity's subject). */
  id: number;
  login: string;
  name?: string | null;
  /** The public profile email `/user` returns (often null on real GitHub). */
  publicEmail?: string | null;
  emails?: FakeEmail[];
  /** Org login -> membership state. */
  orgs?: Record<string, "active" | "pending">;
};

/** What the fake can be told, in process or over HTTP. */
export type FakeGithubControl = {
  /** Adds or replaces a user (by login). */
  addUser(u: FakeUser): Promise<void>;
  /** Who the authorize step signs in as; null = deny. */
  as(login: string | null): Promise<void>;
  /** Forgets users, codes, tokens and the current user. */
  reset(): Promise<void>;
};

export type FakeGithub = FakeGithubControl & {
  url: string;
  clientId: string;
  clientSecret: string;
  /** The server vars that point it here. */
  vars: Record<"GITHUB_CLIENT_ID" | "GITHUB_CLIENT_SECRET" | "GITHUB_BASE_URL" | "GITHUB_API_URL", string>;
  /** Every request, for assertions: "METHOD /path". */
  log: string[];
  stop(): Promise<void>;
};

type Grant = { login: string; redirectUri: string; challenge: string | null; method: string | null; scope: string; expires: number };

const CODE_TTL_MS = 10 * 60_000;

export async function startFakeGithub(opts: { port?: number; hostname?: string; clientId?: string; clientSecret?: string } = {}): Promise<FakeGithub> {
  const clientId = opts.clientId ?? "fake-client-id";
  const clientSecret = opts.clientSecret ?? "fake-client-secret";
  const users = new Map<string, FakeUser>();
  const codes = new Map<string, Grant>();
  const tokens = new Map<string, { login: string; scope: string }>();
  let current: string | null = null;
  const log: string[] = [];

  const control: FakeGithubControl = {
    async addUser(u) {
      users.set(u.login, u);
    },
    async as(login) {
      current = login;
    },
    async reset() {
      users.clear();
      codes.clear();
      tokens.clear();
      current = null;
    },
  };

  function authorize(url: URL): Response {
    const q = url.searchParams;
    const redirectUri = q.get("redirect_uri");
    const state = q.get("state");
    if (q.get("client_id") !== clientId) return text(404, "unknown client_id");
    if (!redirectUri) return text(400, "redirect_uri is required");
    const back = new URL(redirectUri);
    if (state !== null) back.searchParams.set("state", state);
    const login = q.get("login") ?? current;
    const user = login ? users.get(login) : undefined;
    if (!user) {
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("error_description", "The user has denied your application access.");
      return redirect(back);
    }
    const method = q.get("code_challenge_method");
    if (q.get("code_challenge") && method !== "S256") return text(400, "only code_challenge_method=S256");
    const code = randomToken();
    codes.set(code, { login: user.login, redirectUri, challenge: q.get("code_challenge"), method, scope: q.get("scope") ?? "", expires: Date.now() + CODE_TTL_MS });
    back.searchParams.set("code", code);
    return redirect(back);
  }

  async function accessToken(req: Request, url: URL): Promise<Response> {
    const p = await params(req, url);
    const asJson = (req.headers.get("accept") ?? "").includes("json");
    const fail = (error: string, description: string) => oauthAnswer(asJson, { error, error_description: description });
    if (p.get("client_id") !== clientId || p.get("client_secret") !== clientSecret) return fail("incorrect_client_credentials", "The client_id and/or client_secret passed are incorrect.");
    const code = p.get("code") ?? "";
    const grant = codes.get(code);
    codes.delete(code); // single use, as on GitHub
    if (!grant || grant.expires < Date.now()) return fail("bad_verification_code", "The code passed is incorrect or expired.");
    const redirectUri = p.get("redirect_uri");
    if (redirectUri !== null && redirectUri !== grant.redirectUri) return fail("redirect_uri_mismatch", "The redirect_uri MUST match the registered callback URL for this application.");
    if (grant.challenge) {
      const verifier = p.get("code_verifier");
      if (!verifier || (await s256(verifier)) !== grant.challenge) return fail("bad_verification_code", "The code_verifier does not match the code_challenge.");
    }
    const token = `gho_${randomToken()}`;
    tokens.set(token, { login: grant.login, scope: grant.scope });
    return oauthAnswer(asJson, { access_token: token, token_type: "bearer", scope: grant.scope.split(/[\s,]+/).filter(Boolean).join(",") });
  }

  function api(req: Request, path: string): Response {
    const auth = /^(?:bearer|token)\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
    const t = auth ? tokens.get(auth[1]!) : undefined;
    const user = t ? users.get(t.login) : undefined;
    if (!t || !user) return Response.json({ message: "Bad credentials" }, { status: 401 });
    const scopes = new Set(t.scope.split(/[\s,]+/).filter(Boolean));
    if (path === "/user") {
      return Response.json({ id: user.id, login: user.login, name: user.name ?? null, email: user.publicEmail ?? null, type: "User" });
    }
    if (path === "/user/emails") {
      if (!scopes.has("user:email") && !scopes.has("user")) return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json((user.emails ?? []).map((e) => ({ email: e.email, verified: e.verified, primary: e.primary ?? false, visibility: e.primary ? "private" : null })));
    }
    const m = /^\/user\/memberships\/orgs\/([^/]+)$/.exec(path);
    if (m) {
      if (!scopes.has("read:org")) return Response.json({ message: "You need at least read:org scope or user scope to list your organization memberships." }, { status: 403 });
      const org = decodeURIComponent(m[1]!);
      const state = user.orgs?.[org] ?? user.orgs?.[Object.keys(user.orgs ?? {}).find((k) => k.toLowerCase() === org.toLowerCase()) ?? ""];
      if (!state) return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json({ state, role: "member", organization: { login: org }, user: { login: user.login } });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  async function controlRoute(req: Request, path: string): Promise<Response> {
    const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : {};
    if (path === "/_fake/users") await control.addUser(body as unknown as FakeUser);
    else if (path === "/_fake/as") await control.as(typeof body.login === "string" ? body.login : null);
    else if (path === "/_fake/reset") await control.reset();
    else return text(404, "no such control route");
    return Response.json({ ok: true });
  }

  const server = Bun.serve({
    port: opts.port ?? 0,
    hostname: opts.hostname ?? "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname.replace(/^\/api\/v3(?=\/)/, "");
      log.push(`${req.method} ${path}`);
      if (path.startsWith("/_fake/") && req.method === "POST") return controlRoute(req, path);
      if (path === "/login/oauth/authorize" && req.method === "GET") return authorize(url);
      if (path === "/login/oauth/access_token" && req.method === "POST") return accessToken(req, url);
      if (req.method === "GET" && path.startsWith("/user")) return api(req, path);
      return text(404, "Not Found");
    },
  });
  const url = `http://${opts.hostname ?? "127.0.0.1"}:${server.port}`;
  return {
    ...control,
    url,
    clientId,
    clientSecret,
    vars: { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret, GITHUB_BASE_URL: url, GITHUB_API_URL: url },
    log,
    stop: async () => void (await server.stop(true)),
  };
}

/** Programs a fake started elsewhere (e.g. by run.ts), over HTTP. Works under Node. */
export function fakeGithubClient(url: string): FakeGithubControl {
  const post = async (path: string, body: unknown) => {
    const res = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`fake GitHub ${path} -> ${res.status}: ${await res.text()}`);
  };
  return {
    addUser: (u) => post("/_fake/users", u),
    as: (login) => post("/_fake/as", { login }),
    reset: () => post("/_fake/reset", {}),
  };
}

/** The PKCE S256 challenge of a verifier (RFC 7636): b64url(sha256(verifier)). */
export async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The token endpoint's parameters: form or JSON body, then the query string (GitHub accepts all three). */
async function params(req: Request, url: URL): Promise<URLSearchParams> {
  const out = new URLSearchParams(url.searchParams);
  const type = req.headers.get("content-type") ?? "";
  const raw = await req.text();
  if (!raw) return out;
  if (type.includes("json")) {
    for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) if (typeof v === "string") out.set(k, v);
  } else {
    for (const [k, v] of new URLSearchParams(raw)) out.set(k, v);
  }
  return out;
}

/** GitHub answers the token endpoint with 200 even for errors; JSON with Accept: application/json, else form-encoded. */
function oauthAnswer(asJson: boolean, body: Record<string, string>): Response {
  return asJson ? Response.json(body) : new Response(new URLSearchParams(body).toString(), { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
}

function redirect(to: URL): Response {
  return new Response(null, { status: 302, headers: { Location: to.toString() } });
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}
