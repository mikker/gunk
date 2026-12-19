// The home-screen routes on a real Worker: an app's index.html with its head
// tags, `<root>/_manifest` and `<root>/_icon/<size>`, on /c/ and /s/, and that
// they deny like every other artifact target.

import { env, SELF } from "cloudflare:test";
import { importSigningKey, signCapability } from "@gunk/shared";
import { describe, expect, it } from "vitest";
import { ARTIFACT_HEADERS } from "./headers";

const ORIGIN = "https://gunk.test";
const admin = { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}` };

function call(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...init });
}

async function createApp({ icon, ...body }: Record<string, unknown>, html: string | Uint8Array) {
  const r = await call("/api/items", { method: "POST", headers: admin, body: JSON.stringify(body) });
  expect(r.status).toBe(201);
  const created = (await r.json()) as { item: { id: string }; viewUrl: string | null; editUrl: string | null };
  const put = await call(`/api/items/${created.item.id}/files/index.html`, { method: "PUT", headers: admin, body: html });
  expect(put.status).toBe(200);
  // An icon is set after creation, as the dashboard and CLI do.
  if (icon) expect((await call(`/api/items/${created.item.id}`, { method: "PATCH", headers: admin, body: JSON.stringify({ icon }) })).status).toBe(200);
  return created;
}

async function openCap(id: string): Promise<string> {
  const r = await call(`/api/items/${id}/open`, { method: "POST", headers: admin, body: JSON.stringify({ role: "write" }) });
  return new URL(((await r.json()) as { url: string }).url).pathname.replace(/\/$/, "");
}

function expectSandbox(r: Response, what: string, cache = "private, no-store") {
  for (const [k, v] of Object.entries({ ...ARTIFACT_HEADERS, "Cache-Control": cache })) {
    expect([what, k, r.headers.get(k)]).toEqual([what, k, v]);
  }
}

function pngSize(b: Uint8Array): [number, number] {
  const v = new DataView(b.buffer, b.byteOffset);
  expect(String.fromCharCode(...b.subarray(1, 4))).toBe("PNG");
  return [v.getUint32(16), v.getUint32(20)];
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Groceries</title></head><body><h1>Hi</h1></body></html>`;

describe("an app as a home-screen app", () => {
  it("adds the head tags to index.html, on /c/ and /s/", async () => {
    const { item, viewUrl } = await createApp({ title: "Groceries & co", linkAccess: "read", icon: { kind: "phosphor", value: "rocket" } }, PAGE);
    const cap = await openCap(item.id);
    const link = new URL(viewUrl!).pathname.replace(/\/$/, "");
    for (const root of [cap, link]) {
      const r = await call(`${root}/`);
      expect(r.status).toBe(200);
      expectSandbox(r, root);
      expect(r.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      const html = await r.text();
      expect(html).toContain(
        `<title>Groceries</title><link rel="manifest" href="${root}/_manifest"><link rel="apple-touch-icon" href="${root}/_icon/180">`,
      );
      expect(html).toContain(`<meta name="apple-mobile-web-app-title" content="Groceries &#38; co">`);
      expect(html).toContain(`<meta name="theme-color" content="#ffffff"></head><body><h1>Hi</h1>`);
      const head = await call(`${root}/`, { method: "HEAD" });
      expect([head.status, await head.text()]).toEqual([200, ""]);
      // The file itself, by name, is as uploaded.
      expect(await (await call(`${root}/index.html`)).text()).toBe(PAGE);
    }
  });

  it("serves the manifest and the icons, revalidated by ETag", async () => {
    const { item } = await createApp({ title: "Groceries", icon: { kind: "phosphor", value: "rocket" } }, PAGE);
    const cap = await openCap(item.id);
    const m = await call(`${cap}/_manifest`);
    expect(m.status).toBe(200);
    expectSandbox(m, "manifest");
    expect(m.headers.get("Content-Type")).toBe("application/manifest+json; charset=utf-8");
    const manifest = (await m.json()) as { name: string; start_url: string; scope: string; display: string; icons: { src: string; sizes: string }[] };
    // A capability expires: the app starts at its relaunch page, which mints a fresh one (open.ts).
    expect(manifest).toMatchObject({ name: "Groceries", start_url: `/_/open/${item.id}`, scope: "/", display: "standalone" });

    for (const icon of manifest.icons) {
      const r = await call(new URL(icon.src, `${ORIGIN}${cap}/_manifest`).pathname);
      expect([icon.src, r.status, r.headers.get("Content-Type")]).toEqual([icon.src, 200, "image/png"]);
      expectSandbox(r, icon.src, "private, no-cache");
      const size = Number(icon.sizes.split("x")[0]);
      expect(pngSize(new Uint8Array(await r.arrayBuffer()))).toEqual([size, size]);
    }
    const touch = await call(`${cap}/_icon/180`);
    expect(pngSize(new Uint8Array(await touch.arrayBuffer()))).toEqual([180, 180]);
    const etag = touch.headers.get("ETag")!;
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    const again = await call(`${cap}/_icon/180`, { headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);
    expectSandbox(again, "304", "private, no-cache");
    expect(again.headers.get("ETag")).toBe(etag);

    // A new title is a new icon (the letter may change).
    await call(`/api/items/${item.id}`, { method: "PATCH", headers: admin, body: JSON.stringify({ title: "Shopping" }) });
    const changed = await call(`${cap}/_icon/180`, { headers: { "If-None-Match": etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("ETag")).not.toBe(etag);
    await changed.body?.cancel();

    const any = await call(`${cap}/_icon/any`);
    expect(any.headers.get("Content-Type")).toBe("image/svg+xml");
    const svg = await any.text();
    expect(svg).toMatch(/^<svg /);
    // The rocket, from Phosphor's font in ASSETS (not the fallback letter, a stroke).
    expect(svg).toMatch(/<path fill="#fff" transform="[^"]+" d="M/);
  });

  it("leaves the page's own tags, and all of them when it opts out", async () => {
    const own = `<!doctype html><head><link rel="manifest" href="./app.webmanifest"><meta name="apple-mobile-web-app-title" content="Mine"></head>`;
    const { item } = await createApp({ title: "T" }, own);
    const cap = await openCap(item.id);
    const html = await (await call(`${cap}/`)).text();
    expect(html.match(/rel="manifest"/g)).toHaveLength(1);
    expect(html.match(/apple-mobile-web-app-title/g)).toHaveLength(1);
    expect(html).toContain("apple-touch-icon");

    const off = `<!doctype html><head><meta name="gunk-install" content="off"></head><body>x</body>`;
    const opted = await createApp({ title: "T" }, off);
    expect(await (await call(`${await openCap(opted.item.id)}/`)).text()).toBe(off);
  });

  it("serves a page that isn't UTF-8 as it is", async () => {
    const latin1 = new Uint8Array([...new TextEncoder().encode("<!doctype html><head><title>caf"), 0xe9, ...new TextEncoder().encode("</title></head>")]);
    const { item } = await createApp({ title: "T" }, latin1);
    const r = await call(`${await openCap(item.id)}/`);
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([...latin1]);
  });

  it("denies like every other target", async () => {
    const { item } = await createApp({ title: "T" }, PAGE);
    const key = await importSigningKey(env.SIGNING_KEY);
    const expired = await signCapability(key, { i: item.id, r: "view", v: 0, e: Math.floor(Date.now() / 1000) - 5, u: "usr_owner" });
    const forged = await signCapability(await importSigningKey("not-the-key"), { i: item.id, r: "owner", v: 0, e: 4e9, u: "usr_owner" });
    const secret = "a".repeat(43);
    const cap = await openCap(item.id);
    // The same answer as `_meta` gives for each bad credential.
    for (const root of [`/c/${expired}`, `/c/${forged}`, `/s/${item.id}.${secret}`]) {
      const meta = await call(`${root}/_meta`);
      expect(meta.status).toBeGreaterThanOrEqual(403);
      for (const target of ["_manifest", "_icon/192", "_icon/512-maskable"]) {
        const r = await call(`${root}/${target}`);
        expect([root, target, r.status]).toEqual([root, target, meta.status]);
        expectSandbox(r, target);
      }
    }
    const cases: [string, RequestInit | undefined, number][] = [
      [`${cap}/_icon/64`, undefined, 404],
      [`${cap}/_manifest/x`, undefined, 404],
      [`${cap}/_manifest`, { method: "POST", body: "{}" }, 405],
    ];
    for (const [path, init, status] of cases) {
      const r = await call(path, init);
      expect([path, r.status]).toEqual([path, status]);
      expectSandbox(r, path);
      await r.body?.cancel();
    }
    // Revoking the link fences the manifest too.
    const shared = await createApp({ title: "T", linkAccess: "read" }, PAGE);
    const link = new URL(shared.viewUrl!).pathname.replace(/\/$/, "");
    expect((await call(`${link}/_manifest`)).status).toBe(200);
    await call(`/api/items/${shared.item.id}/share`, { method: "POST", headers: admin, body: JSON.stringify({ linkAccess: "none" }) });
    const revoked = await call(`${link}/_icon/180`);
    expect(revoked.status).toBe((await call(`${link}/_meta`)).status);
    expect(revoked.status).toBeGreaterThanOrEqual(403);
  });

  it("refuses files under the reserved names", async () => {
    const { item } = await createApp({ title: "T" }, PAGE);
    for (const path of ["_manifest", "_icon/192"]) {
      const r = await call(`/api/items/${item.id}/files/${path}`, { method: "PUT", headers: admin, body: "x" });
      expect([path, r.status]).toEqual([path, 400]);
    }
  });
});
