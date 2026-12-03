import { describe, expect, test } from "bun:test";
import { formatLinkToken, mintLinkSecret, signCapability } from "./capability";
import { mintId } from "./id";
import { capRoot, itemRootOf, linkRoot, matchRoute } from "./routes";
import { importSigningKey } from "./signing";

const key = await importSigningKey("k");
const id = await mintId(key);
const cap = await signCapability(key, { i: id, r: "read", v: 1, e: 2_000_000_000 });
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
    for (const n of ["share", "open", "restore"] as const) expect(api("POST", `/api/items/x/${n}`)).toEqual({ name: `item.${n}`, item: "x" });
    expect(api("GET", "/api/items/x/history")).toEqual({ name: "item.history", item: "x" });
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
