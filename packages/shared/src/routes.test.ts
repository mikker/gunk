import { describe, expect, test } from "bun:test";
import { formatLinkToken, mintLinkSecret, signCapability } from "./capability";
import { mintId } from "./id";
import { API_METHODS, capRoot, itemRootOf, linkRoot, matchRoute, PUBLIC_API_ROUTES } from "./routes";
import { importSigningKey } from "./signing";

const key = await importSigningKey("k");
const id = await mintId(key);
const cap = await signCapability(key, { i: id, r: "view", v: 1, e: 2_000_000_000, u: "usr_owner" });
const secret = mintLinkSecret();
const token = formatLinkToken(id, secret);

describe("top level", () => {
  test("root and UI", () => {
    expect(matchRoute("GET", "/")).toEqual({ kind: "redirect", location: "/_/", status: 302 });
    expect(matchRoute("GET", "/_")).toEqual({ kind: "redirect", location: "/_/", status: 301 });
    expect(matchRoute("GET", "/_/")).toEqual({ kind: "ui", path: "" });
    expect(matchRoute("GET", "/_/items/abc")).toEqual({ kind: "ui", path: "items/abc" });
  });
  test("sdk and mcp", () => {
    expect(matchRoute("GET", "/_sdk.js")).toEqual({ kind: "sdk" });
    expect(matchRoute("POST", "/mcp")).toEqual({ kind: "mcp" });
    expect(matchRoute("POST", "/mcp/x")).toEqual({ kind: "not_found" });
  });
  test("the UI kit's stylesheet and guide", () => {
    expect(matchRoute("GET", "/_kit.css")).toEqual({ kind: "kit", file: "css" });
    expect(matchRoute("HEAD", "/_kit.md")).toEqual({ kind: "kit", file: "md" });
    for (const p of ["/_kit.css/x", "/_kit.md/", "/_kit", "/_kit.js"]) expect(matchRoute("GET", p)).toEqual({ kind: "not_found" });
  });
  test("everything else is not found", () => {
    for (const p of ["/favicon.ico", "/a/x", "/index.html", "//", "/api2"]) expect(matchRoute("GET", p)).toEqual({ kind: "not_found" });
  });
});

describe("CLI releases", () => {
  test("install.sh and the manifest", () => {
    expect(matchRoute("GET", "/install.sh")).toEqual({ kind: "install" });
    expect(matchRoute("HEAD", "/install.sh")).toEqual({ kind: "install" });
    expect(matchRoute("POST", "/install.sh")).toEqual({ kind: "method_not_allowed", allow: ["GET", "HEAD"] });
    expect(matchRoute("GET", "/install.sh/x")).toEqual({ kind: "not_found" });
    expect(matchRoute("GET", "/cli/latest.json")).toEqual({ kind: "cli", key: "cli/latest.json" });
    expect(matchRoute("PUT", "/cli/latest.json")).toEqual({ kind: "method_not_allowed", allow: ["GET", "HEAD"] });
  });
  test("release files", () => {
    expect(matchRoute("GET", "/cli/0.1.0/gunk-linux-x64")).toEqual({ kind: "cli", key: "cli/0.1.0/gunk-linux-x64" });
    expect(matchRoute("GET", "/cli/1.2.3-rc.1/manifest.json")).toEqual({ kind: "cli", key: "cli/1.2.3-rc.1/manifest.json" });
    expect(matchRoute("DELETE", "/cli/0.1.0/gunk-linux-x64")).toEqual({ kind: "method_not_allowed", allow: ["GET", "HEAD"] });
  });
  test("nothing outside cli/ and nothing but strict names", () => {
    for (const p of [
      "/cli",
      "/cli/",
      "/cli/latest.json/",
      "/cli/0.1.0",
      "/cli/0.1.0/",
      "/cli/0.1.0/gunk-linux-x64/",
      "/cli/0.1.0/gunk-linux-x64/x",
      "/cli/../items/x/files/a",
      "/cli/0.1.0/../../items/x",
      "/cli/%2e%2e/latest.json",
      "/cli/0.1.0/..%2Flatest.json",
      "/cli/0.1.0/%2e%2e%2f%2e%2e%2fitems",
      "/cli/0.1.0/gunk-linux-x64%00",
      "/cli/0.1.0/gunk-linux-x64.sh",
      "/cli/0.1.0/other",
      "/cli/01.0.0/gunk-linux-x64",
      "/cli/v0.1.0/gunk-linux-x64",
      "/cli/0.1/gunk-linux-x64",
      "/cli/./latest.json",
      "/cli//latest.json",
      "/cli/0.1.0/GUNK-linux-x64",
      "/cli/latest.json%00",
    ]) {
      expect([p, matchRoute("GET", p)]).toEqual([p, { kind: "not_found" }]);
    }
  });
});

describe("/api", () => {
  const api = (m: string, p: string) => {
    const r = matchRoute(m, p);
    return r.kind === "api" ? r.route : r;
  };
  test("session and tokens", () => {
    expect(api("GET", "/api/session")).toEqual({ name: "session.get" });
    expect(api("POST", "/api/session")).toEqual({ name: "session.login" });
    expect(api("DELETE", "/api/session")).toEqual({ name: "session.logout" });
    expect(api("POST", "/api/tokens")).toEqual({ name: "tokens.create" });
    expect(api("GET", "/api/tokens")).toEqual({ name: "tokens.list" });
    expect(api("DELETE", "/api/tokens/t1")).toEqual({ name: "tokens.delete", tokenId: "t1" });
  });
  test("items", () => {
    expect(api("POST", "/api/items")).toEqual({ name: "items.create" });
    expect(api("GET", "/api/items")).toEqual({ name: "items.list" });
    expect(api("GET", "/api/items/my-slug")).toEqual({ name: "item.get", item: "my-slug" });
    expect(api("HEAD", `/api/items/${id}`)).toEqual({ name: "item.get", item: id });
    expect(api("PATCH", `/api/items/${id}`)).toEqual({ name: "item.patch", item: id });
    expect(api("DELETE", `/api/items/${id}`)).toEqual({ name: "item.delete", item: id });
    for (const n of ["share", "open", "restore", "fork"] as const) expect(api("POST", `/api/items/x/${n}`)).toEqual({ name: `item.${n}`, item: "x" });
    expect(api("GET", "/api/items/x/history")).toEqual({ name: "item.history", item: "x" });
    expect(api("GET", "/api/items/x/comments")).toEqual({ name: "item.comments", item: "x" });
    expect(api("POST", "/api/items/x/comments")).toEqual({ name: "item.comments", item: "x" });
    expect(api("PATCH", "/api/items/x/comments/t1")).toEqual({ name: "item.comment", item: "x", thread: "t1" });
    expect(matchRoute("DELETE", "/api/items/x/comments/t1")).toEqual({ kind: "method_not_allowed", allow: ["PATCH"] });
    expect(matchRoute("GET", "/api/items/x/comments/t1/more")).toEqual({ kind: "not_found" });
  });
  test("data pointers", () => {
    expect(api("GET", "/api/items/x/data")).toEqual({ name: "item.data", item: "x", pointer: "" });
    expect(api("GET", "/api/items/x/data/")).toEqual({ name: "item.data", item: "x", pointer: "" });
    expect(api("PUT", "/api/items/x/data/todos/t1")).toEqual({ name: "item.data", item: "x", pointer: "/todos/t1" });
    expect(api("PATCH", "/api/items/x/data/a~1b/%C3%A9")).toEqual({ name: "item.data", item: "x", pointer: "/a~1b/é" });
    expect(api("POST", "/api/items/x/data/list")).toEqual({ name: "item.data", item: "x", pointer: "/list" });
    expect(api("DELETE", "/api/items/x/data/k")).toEqual({ name: "item.data", item: "x", pointer: "/k" });
  });
  test("text and files", () => {
    expect(api("GET", "/api/items/x/text")).toEqual({ name: "item.text", item: "x" });
    expect(api("PUT", "/api/items/x/text")).toEqual({ name: "item.text", item: "x" });
    expect(api("POST", "/api/items/x/text/patch")).toEqual({ name: "item.text_patch", item: "x" });
    expect(api("PUT", "/api/items/x/files/assets/app%20v2.js")).toEqual({ name: "item.file", item: "x", path: "assets/app v2.js" });
    expect(api("DELETE", "/api/items/x/files/index.html")).toEqual({ name: "item.file", item: "x", path: "index.html" });
  });
  test("bad file paths are 400", () => {
    for (const p of ["/api/items/x/files", "/api/items/x/files/a/../b", "/api/items/x/files/_data", "/api/items/x/files/a//b", "/api/items/x/files/a%00"]) {
      expect(matchRoute("PUT", p).kind).toBe("bad_request");
    }
  });
  test("method not allowed lists what is", () => {
    expect(matchRoute("PUT", "/api/items")).toEqual({ kind: "method_not_allowed", allow: ["GET", "POST"] });
    expect(matchRoute("GET", "/api/items/x/share")).toEqual({ kind: "method_not_allowed", allow: ["POST"] });
    expect(matchRoute("POST", "/api/items/x/text")).toEqual({ kind: "method_not_allowed", allow: ["GET", "PUT"] });
  });
  test("unknown is not found", () => {
    expect(matchRoute("GET", "/api")).toEqual({ kind: "not_found" });
    expect(matchRoute("GET", "/api/nope")).toEqual({ kind: "not_found" });
    expect(matchRoute("GET", "/api/items/x/nope")).toEqual({ kind: "not_found" });
    expect(matchRoute("GET", "/api/items/x/text/nope")).toEqual({ kind: "not_found" });
  });
  test("bad percent-encoding is 400", () => {
    expect(matchRoute("GET", "/api/items/%E0%A4%A")).toEqual({ kind: "bad_request", reason: "bad percent-encoding" });
  });
});

describe("/api users and teams (PLAN-AUTH §4.1)", () => {
  const api = (m: string, p: string) => {
    const r = matchRoute(m, p);
    return r.kind === "api" ? r.route : r;
  };
  test("auth", () => {
    expect(api("GET", "/api/auth/providers")).toEqual({ name: "auth.providers" });
    expect(api("POST", "/api/auth/login")).toEqual({ name: "auth.login" });
    expect(api("GET", "/api/auth/github")).toEqual({ name: "auth.github" });
    expect(api("GET", "/api/auth/github/callback")).toEqual({ name: "auth.github_callback" });
    expect(api("POST", "/api/auth/invite")).toEqual({ name: "auth.invite" });
    expect(api("POST", "/api/auth/register")).toEqual({ name: "auth.register" });
    expect(api("POST", "/api/auth/device")).toEqual({ name: "auth.device" });
    expect(api("POST", "/api/auth/device/token")).toEqual({ name: "auth.device_token" });
    expect(api("POST", "/api/auth/device/approve")).toEqual({ name: "auth.device_approve" });
    expect(matchRoute("GET", "/api/auth/login")).toEqual({ kind: "method_not_allowed", allow: ["POST"] });
    expect(matchRoute("POST", "/api/auth/github")).toEqual({ kind: "method_not_allowed", allow: ["GET"] });
    for (const p of ["/api/auth", "/api/auth/", "/api/auth/nope", "/api/auth/github/x", "/api/auth/constructor", "/api/auth/__proto__", "/api/auth/device/token/x"]) {
      expect([p, matchRoute("POST", p)]).toEqual([p, { kind: "not_found" }]);
    }
  });
  test("me", () => {
    expect(api("PATCH", "/api/me")).toEqual({ name: "me.patch" });
    expect(api("DELETE", "/api/me/identities/github")).toEqual({ name: "me.identity", provider: "github" });
    expect(api("DELETE", "/api/me/identities/oidc%3Ahttps%3A%2F%2Fx")).toEqual({ name: "me.identity", provider: "oidc:https://x" });
    expect(matchRoute("GET", "/api/me")).toEqual({ kind: "method_not_allowed", allow: ["PATCH"] });
    expect(matchRoute("DELETE", "/api/me/identities")).toEqual({ kind: "not_found" });
    expect(matchRoute("DELETE", "/api/me/x/github")).toEqual({ kind: "not_found" });
  });
  test("users", () => {
    expect(api("GET", "/api/users")).toEqual({ name: "users.list" });
    expect(api("HEAD", "/api/users")).toEqual({ name: "users.list" });
    expect(api("PATCH", "/api/users/usr_owner")).toEqual({ name: "user.patch", user: "usr_owner" });
    expect(api("POST", "/api/users/usr_owner/reset")).toEqual({ name: "user.reset", user: "usr_owner" });
    expect(matchRoute("POST", "/api/users")).toEqual({ kind: "method_not_allowed", allow: ["GET"] });
    expect(matchRoute("GET", "/api/users/u/reset")).toEqual({ kind: "method_not_allowed", allow: ["POST"] });
    expect(matchRoute("GET", "/api/users/u/x")).toEqual({ kind: "not_found" });
    expect(matchRoute("PATCH", "/api/users/")).toEqual({ kind: "not_found" });
  });
  test("invites", () => {
    expect(api("GET", "/api/invites")).toEqual({ name: "invites.list" });
    expect(api("POST", "/api/invites")).toEqual({ name: "invites.create" });
    expect(api("DELETE", "/api/invites/inv_x")).toEqual({ name: "invite.delete", invite: "inv_x" });
    expect(matchRoute("PUT", "/api/invites")).toEqual({ kind: "method_not_allowed", allow: ["GET", "POST"] });
    expect(matchRoute("DELETE", "/api/invites/a/b")).toEqual({ kind: "not_found" });
  });
  test("teams", () => {
    expect(api("GET", "/api/teams")).toEqual({ name: "teams.list" });
    expect(api("POST", "/api/teams")).toEqual({ name: "teams.create" });
    expect(api("GET", "/api/teams/design")).toEqual({ name: "team.get", team: "design" });
    expect(api("PATCH", "/api/teams/design")).toEqual({ name: "team.patch", team: "design" });
    expect(api("PUT", "/api/teams/design/members/usr_owner")).toEqual({ name: "team.member", team: "design", user: "usr_owner" });
    expect(api("DELETE", "/api/teams/design/members/usr_owner")).toEqual({ name: "team.member", team: "design", user: "usr_owner" });
    expect(matchRoute("DELETE", "/api/teams/design")).toEqual({ kind: "method_not_allowed", allow: ["GET", "PATCH"] });
    expect(matchRoute("GET", "/api/teams/design/members/u")).toEqual({ kind: "method_not_allowed", allow: ["PUT", "DELETE"] });
    for (const p of ["/api/teams/design/members", "/api/teams/design/members/", "/api/teams/design/x/u", "/api/teams/design/members/u/x"]) {
      expect([p, matchRoute("PUT", p)]).toEqual([p, { kind: "not_found" }]);
    }
    expect(matchRoute("GET", "/api/teams/%E0%A4%A")).toEqual({ kind: "bad_request", reason: "bad percent-encoding" });
  });
  test("settings", () => {
    expect(api("GET", "/api/settings")).toEqual({ name: "settings.get" });
    expect(api("PATCH", "/api/settings")).toEqual({ name: "settings.patch" });
    expect(matchRoute("POST", "/api/settings")).toEqual({ kind: "method_not_allowed", allow: ["GET", "PATCH"] });
    expect(matchRoute("GET", "/api/settings/x")).toEqual({ kind: "not_found" });
    for (const m of ["GET", "PUT", "PATCH", "DELETE"]) expect(api(m, "/api/settings/agent")).toEqual({ name: "settings.agent" });
    expect(matchRoute("POST", "/api/settings/agent")).toEqual({ kind: "method_not_allowed", allow: ["GET", "PUT", "PATCH", "DELETE"] });
    expect(matchRoute("GET", "/api/settings/agent/x")).toEqual({ kind: "not_found" });
  });
  test("agent", () => {
    expect(api("POST", "/api/agent/items/notes/prompt")).toEqual({ name: "agent.prompt", item: "notes" });
    expect(api("GET", "/api/agent/items/notes/transcript")).toEqual({ name: "agent.transcript", item: "notes" });
    expect(api("HEAD", "/api/agent/items/notes/transcript")).toEqual({ name: "agent.transcript", item: "notes" });
    expect(api("POST", "/api/agent/items/a%20b/abort")).toEqual({ name: "agent.abort", item: "a b" });
    expect(api("GET", "/api/agent/ws")).toEqual({ name: "agent.ws" });
    expect(api("POST", "/api/agent/signal")).toEqual({ name: "agent.signal" });
    for (const m of ["GET", "PUT", "DELETE"]) expect(api(m, "/api/agent/key")).toEqual({ name: "agent.key" });
    expect(matchRoute("GET", "/api/agent/items/notes/prompt")).toEqual({ kind: "method_not_allowed", allow: ["POST"] });
    expect(matchRoute("POST", "/api/agent/key")).toEqual({ kind: "method_not_allowed", allow: ["GET", "PUT", "DELETE"] });
    expect(matchRoute("GET", "/api/agent/items/%E0%A4%A/transcript")).toEqual({ kind: "bad_request", reason: "bad percent-encoding" });
    for (const p of ["/api/agent", "/api/agent/", "/api/agent/items", "/api/agent/items/notes", "/api/agent/items//prompt", "/api/agent/items/notes/x", "/api/agent/items/notes/prompt/x", "/api/agent/ws/x", "/api/agent/prompt", "/api/agent/transcript"]) {
      expect([p, matchRoute("POST", p)]).toEqual([p, { kind: "not_found" }]);
    }
  });
  test("public routes are the unauthenticated auth routes", () => {
    for (const name of PUBLIC_API_ROUTES) expect(name.startsWith("auth.")).toBe(true);
    expect(PUBLIC_API_ROUTES.has("auth.device_approve")).toBe(false);
    for (const name of PUBLIC_API_ROUTES) expect(API_METHODS[name].length).toBe(1);
  });
});

describe("artifacts", () => {
  const art = (p: string, m = "GET") => matchRoute(m, p);
  test("capability root redirects to a trailing slash", () => {
    expect(art(`/c/${cap}`)).toEqual({ kind: "redirect", location: `/c/${cap}/`, status: 301 });
    expect(art(`/s/${token}`)).toEqual({ kind: "redirect", location: `/s/${token}/`, status: 301 });
  });
  test("auth is parsed, not verified", () => {
    const r = art(`/s/${token}/`);
    expect(r).toEqual({ kind: "artifact", auth: { kind: "link", token, id, secret }, root: `/s/${token}`, target: { kind: "index" } });
    expect(art(`/c/${cap}/`)).toEqual({ kind: "artifact", auth: { kind: "cap", cap }, root: `/c/${cap}`, target: { kind: "index" } });
  });
  test("malformed credentials are not found", () => {
    expect(art("/c/nope/")).toEqual({ kind: "not_found" });
    expect(art(`/s/${id}/`)).toEqual({ kind: "not_found" });
    expect(art("/c/")).toEqual({ kind: "not_found" });
  });
  test("reserved names only at the root", () => {
    const t = (rest: string) => {
      const r = art(`/c/${cap}/${rest}`);
      return r.kind === "artifact" ? r.target : r;
    };
    expect(t("_meta")).toEqual({ kind: "meta" });
    expect(t("_ws")).toEqual({ kind: "ws" });
    expect(t("_yjs")).toEqual({ kind: "yjs" });
    expect(t("_text")).toEqual({ kind: "text" });
    expect(t("_text/patch")).toEqual({ kind: "text_patch" });
    expect(t("_data")).toEqual({ kind: "data", pointer: "" });
    expect(t("_data/todos/0")).toEqual({ kind: "data", pointer: "/todos/0" });
    expect(t("_meta/x")).toEqual({ kind: "not_found" });
    expect(t("_manifest")).toEqual({ kind: "manifest" });
    expect(t("_manifest/x")).toEqual({ kind: "not_found" });
    expect(t("_icon/180")).toEqual({ kind: "icon", size: 180, maskable: false });
    expect(t("_icon/512-maskable")).toEqual({ kind: "icon", size: 512, maskable: true });
    expect(t("_icon/any")).toEqual({ kind: "icon", size: "any", maskable: false });
    for (const bad of ["_icon", "_icon/", "_icon/64", "_icon/0192", "_icon/192.png", "_icon/192-x", "_icon/192/x"]) {
      expect([bad, t(bad)]).toEqual([bad, { kind: "not_found" }]);
    }
    expect(t("_text/x")).toEqual({ kind: "not_found" });
    expect(t("sub/_data")).toEqual({ kind: "file", path: "sub/_data" });
  });
  test("files", () => {
    const t = (rest: string) => {
      const r = art(`/s/${token}/${rest}`);
      return r.kind === "artifact" ? r.target : r;
    };
    expect(t("img.png")).toEqual({ kind: "file", path: "img.png" });
    expect(t("a/b%20c.css")).toEqual({ kind: "file", path: "a/b c.css" });
    expect(t("docs/")).toEqual({ kind: "file", path: "docs/index.html" });
    expect(t("a//b").kind).toBe("bad_path");
    expect(t("a/%2E%2E/b").kind).toBe("bad_path");
  });
  test("builders and itemRootOf", () => {
    expect(capRoot(cap)).toBe(`/c/${cap}`);
    expect(linkRoot(token)).toBe(`/s/${token}`);
    expect(itemRootOf(`/s/${token}/a/b/page.html`)).toBe(`/s/${token}`);
    expect(itemRootOf(`/c/${cap}`)).toBe(`/c/${cap}`);
    expect(itemRootOf("/_/items")).toBeNull();
  });
});
