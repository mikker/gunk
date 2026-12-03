// The artifact sandbox in a real browser (PLAN §4.3, §4.4, §9 Wave 3): a crafted
// app served through /c/<cap>/ and /s/<token>/ works (modules, fonts, CSS,
// images, the SDK, the storage shim, dialogs, popups), and can't reach what it
// mustn't (the owner's API and UI, other items, cookies, the Referer).

import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { api, base, logIn } from "./env";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

const INDEX = `<!doctype html>
<html><head><meta charset="utf-8"><title>Sandbox fixture</title>
<link rel="stylesheet" href="./style.css">
<script src="/_sdk.js"></script>
<script type="module" src="./app.js"></script>
</head><body>
<h1 id="title">Toilet</h1>
<img id="img" src="./img/x.png" alt="">
<a id="popup" target="_blank" href="#">popup</a>
<a id="leave" href="#">leave</a>
</body></html>`;

const STYLE = `@font-face { font-family: "E2E"; src: url("./font.ttf") format("truetype"); }
h1 { font-family: "E2E", monospace; color: rgb(1, 2, 3); }`;

const APP = `import { answer } from "./lib/mod.js";
window.moduleAnswer = answer;`;

const MOD = `export const answer = 42;`;

/** A page without the SDK, to show the browser itself refuses storage in the sandbox. */
const PLAIN = `<!doctype html><meta charset="utf-8"><title>plain</title><p>plain`;

/** An SVG that tries to act on the control origin when opened directly. */
const EVIL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>
var root = document.documentElement;
root.setAttribute("data-origin", String(self.origin));
fetch("/api/items", { credentials: "include" }).then(function (r) { return r.text(); }).then(
  function (t) { root.setAttribute("data-api", "read:" + t.slice(0, 40)); },
  function () { root.setAttribute("data-api", "blocked"); });
try { root.setAttribute("data-cookie", "read:" + document.cookie); } catch (e) { root.setAttribute("data-cookie", "threw"); }
</script></svg>`;

type Fixture = { id: string; cap: string; view: string; edit: string };

let app: Fixture;
let other: { id: string; view: string };
let third: { server: HttpServer; origin: string; requests: { url: string; referer: string | undefined }[] };

test.beforeAll(async () => {
  const a = api();
  const created = await a.create({ title: "Sandbox fixture", body: "hello", data: { n: 0 }, linkAccess: "write" });
  const id = created.item.id;
  const font = await readFile(join(import.meta.dirname, "../fixtures/dejavu-subset.ttf"));
  await a.putFile(id, "index.html", INDEX, "text/html");
  await a.putFile(id, "style.css", STYLE, "text/css");
  await a.putFile(id, "app.js", APP, "text/javascript");
  await a.putFile(id, "lib/mod.js", MOD, "text/javascript");
  await a.putFile(id, "font.ttf", new Uint8Array(font), "font/ttf");
  await a.putFile(id, "img/x.png", new Uint8Array(PNG), "image/png");
  await a.putFile(id, "plain.html", PLAIN, "text/html");
  await a.putFile(id, "evil.svg", EVIL_SVG, "image/svg+xml");
  await a.putFile(id, "deep/er/page.html", `<!doctype html><script src="/_sdk.js"></script><p>deep`, "text/html");
  app = { id, cap: await a.open(id, "write"), view: created.viewUrl!, edit: created.editUrl! };

  const o = await a.create({ title: "Other item", body: "other secret", data: { secret: "other" }, linkAccess: "read" });
  other = { id: o.item.id, view: o.viewUrl! };

  // The "third party": a second local server that records what it is sent.
  const requests: { url: string; referer: string | undefined }[] = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? "", referer: req.headers.referer });
    if (req.url?.startsWith("/pixel")) {
      res.writeHead(200, { "Content-Type": "image/png", "Access-Control-Allow-Origin": "*" });
      res.end(PNG);
    } else {
      res.writeHead(200, { "Content-Type": "text/html", "Access-Control-Allow-Origin": "*" });
      res.end(`<!doctype html><title>third</title><p id="third">third party`);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  third = { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
});

test.afterAll(async () => {
  await new Promise((r) => third?.server.close(r));
});

const roots = () => [
  ["owner capability /c/", app.cap],
  ["view link /s/", app.view],
] as const;

test.describe("assets load under a capability", () => {
  for (const which of ["owner capability /c/", "view link /s/"] as const) {
    test(`module script, @font-face, CSS and a relative image (${which})`, async ({ page }) => {
      const root = roots().find(([w]) => w === which)![1];
      const failed: string[] = [];
      page.on("requestfailed", (r) => failed.push(r.url()));
      page.on("response", (r) => {
        if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
      });
      const res = await page.goto(root);
      expect(res!.headers()["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
      expect(await page.evaluate(() => self.origin)).toBe("null");

      await expect.poll(() => page.evaluate(() => (window as any).moduleAnswer)).toBe(42);
      expect(await page.evaluate(() => getComputedStyle(document.getElementById("title")!).color)).toBe("rgb(1, 2, 3)");
      await expect
        .poll(() =>
          page.evaluate(async () => {
            await document.fonts.ready;
            return [...document.fonts].find((f) => f.family.replace(/"/g, "") === "E2E")?.status;
          }),
        )
        .toBe("loaded");
      await expect.poll(() => page.evaluate(() => (document.getElementById("img") as HTMLImageElement).naturalWidth)).toBe(1);
      expect(failed).toEqual([]);
    });
  }
});

test.describe("the SDK from the opaque origin", () => {
  test("toilet.data set/subscribe round-trips between two pages", async ({ browser }) => {
    const ctx = await browser.newContext();
    const [a, b] = [await ctx.newPage(), await ctx.newPage()];
    await a.goto(app.edit);
    await b.goto(app.edit);
    await b.evaluate(() => {
      (window as any).seen = [];
      (window as any).toilet.data.subscribe((d: any) => (window as any).seen.push(JSON.parse(JSON.stringify(d))));
    });
    await expect.poll(() => b.evaluate(() => (window as any).seen.length)).toBeGreaterThan(0);
    const ack = await a.evaluate(() => (window as any).toilet.data.set("/fromA", { hello: "B" }));
    expect(ack.dataRev).toBeGreaterThan(0);
    await expect.poll(() => b.evaluate(() => (window as any).seen.at(-1)?.fromA)).toEqual({ hello: "B" });
    // and back, with merge
    await b.evaluate(() => (window as any).toilet.data.merge("", { fromB: 1 }));
    await expect.poll(() => a.evaluate(() => (window as any).toilet.data.get("/fromB"))).toBe(1);
    expect(await api().data(app.id)).toMatchObject({ fromA: { hello: "B" }, fromB: 1 });
    await ctx.close();
  });

  test("toilet.text and presence work between two pages", async ({ browser }) => {
    const ctx = await browser.newContext();
    const [a, b] = [await ctx.newPage(), await ctx.newPage()];
    await a.goto(app.edit);
    await b.goto(app.cap);
    await b.evaluate(() => {
      const w = window as any;
      w.texts = [];
      w.peers = [];
      w.toilet.text.subscribe((t: string) => w.texts.push(t));
      w.toilet.presence.subscribe((p: any[]) => (w.peers = p));
    });
    await expect.poll(() => b.evaluate(() => (window as any).toilet.role)).toBe("owner");
    await a.evaluate(() => (window as any).toilet.presence.set({ name: "Page A" }));
    await expect.poll(() => b.evaluate(() => (window as any).peers.map((p: any) => p.state?.name))).toContain("Page A");
    const ack = await a.evaluate(() => (window as any).toilet.text.patch("hello", "hello from A"));
    expect(ack.textRev).toBeGreaterThan(0);
    await expect.poll(() => b.evaluate(() => (window as any).texts.at(-1)), { timeout: 5000 }).toContain("hello from A");
    expect(await b.evaluate(() => (window as any).toilet.text.get())).toContain("hello from A");
    await a.evaluate(() => (window as any).toilet.text.patch("hello from A", "hello"));
    await ctx.close();
  });

  test("the SDK finds the item root from a page in a subfolder", async ({ page }) => {
    await page.goto(app.view + "deep/er/page.html");
    expect(await page.evaluate(() => (window as any).toilet.root)).toBe(new URL(app.view).pathname.replace(/\/$/, ""));
    expect(await page.evaluate(() => (window as any).toilet.text.get())).toContain("hello");
    await expect.poll(() => page.evaluate(() => (window as any).toilet.data.get("/n"))).toBe(0);
  });

  test("the localStorage shim works where the real one throws", async ({ page }) => {
    await page.goto(app.cap + "plain.html");
    const raw = await page.evaluate(() => {
      try {
        localStorage.getItem("x");
        return "worked";
      } catch (e) {
        return "threw";
      }
    });
    expect(raw).toBe("threw"); // why the shim exists

    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(app.cap);
    const got = await page.evaluate(() => {
      localStorage.setItem("k", "v");
      sessionStorage.setItem("s", "1");
      return [localStorage.getItem("k"), sessionStorage.getItem("s"), localStorage.length, localStorage.getItem("missing")];
    });
    expect(got).toEqual(["v", "1", 1, null]);
    expect(errors).toEqual([]);
  });

  test("alert and confirm don't break the page", async ({ page }) => {
    const dialogs: string[] = [];
    page.on("dialog", (d) => {
      dialogs.push(`${d.type()}:${d.message()}`);
      void d.accept();
    });
    await page.goto(app.cap);
    const r = await page.evaluate(() => {
      alert("hi");
      const ok = confirm("sure?");
      return { ok, alive: (window as any).moduleAnswer };
    });
    expect(dialogs).toEqual(["alert:hi", "confirm:sure?"]);
    expect(r.ok).toBe(true);
    expect(await page.evaluate(() => 1 + 1)).toBe(2);
  });

  test("target=_blank popups escape the sandbox", async ({ page, context }) => {
    await page.goto(app.view);
    await page.evaluate((href) => document.getElementById("popup")!.setAttribute("href", href), `${third.origin}/landing`);
    const [popup] = await Promise.all([context.waitForEvent("page"), page.click("#popup")]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe(`${third.origin}/landing`);
    const inside = await popup.evaluate(() => {
      let storage = "worked";
      try {
        localStorage.setItem("x", "1");
      } catch {
        storage = "threw";
      }
      return { origin: self.origin, storage };
    });
    // A sandboxed popup would have an opaque origin and no storage.
    expect(inside).toEqual({ origin: third.origin, storage: "worked" });
  });
});

test.describe("what an artifact can't do", () => {
  /** Logs the page's context in as the owner, and proves the cookie reads the API from the control origin. */
  async function asLoggedInOwner(page: Page): Promise<void> {
    await logIn(page.context());
    await page.goto(base() + "/_sdk.js");
    const status = await page.evaluate(async () => (await fetch("/api/items", { credentials: "include" })).status);
    expect(status).toBe(200);
  }

  test("can't read /api/items or /_/ with the owner's cookie, nor write with it", async ({ page }) => {
    await asLoggedInOwner(page);
    for (const root of [app.cap, app.view]) {
      await page.goto(root);
      const r = await page.evaluate(async () => {
        const out: Record<string, string> = {};
        for (const path of ["/api/items", "/api/session", "/_/", "/api/tokens"]) {
          try {
            const res = await fetch(path, { credentials: "include" });
            out[path] = `read ${res.status}: ${(await res.text()).slice(0, 60)}`;
          } catch {
            out[path] = "blocked";
          }
        }
        // A blind write: no-cors lets it out, but it must not land.
        try {
          await fetch("/api/items", { method: "POST", mode: "no-cors", credentials: "include", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ title: "CSRF from artifact" }) });
        } catch {
          // fine either way
        }
        return out;
      });
      expect(r).toEqual({ "/api/items": "blocked", "/api/session": "blocked", "/_/": "blocked", "/api/tokens": "blocked" });
    }
    // A form POST navigates the top level; the Lax cookie stays home and Origin is null.
    await page.goto(app.cap);
    await page.evaluate(() => {
      const f = document.createElement("form");
      f.method = "POST";
      f.action = "/api/items";
      f.enctype = "text/plain";
      const i = document.createElement("input");
      i.name = '{"title":"CSRF form","x":"';
      i.value = '"}';
      f.append(i);
      document.body.append(f);
      f.submit();
    });
    await page.waitForLoadState();
    const list = await api().json<{ items: { title: string }[] }>("GET", "/api/items?limit=200");
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.filter((i) => i.title.includes("CSRF"))).toEqual([]);
  });

  test("can't read another item", async ({ page }) => {
    await asLoggedInOwner(page);
    await page.goto(app.edit);
    const r = await page.evaluate(async (o) => {
      const tryRead = async (url: string, init?: RequestInit) => {
        try {
          const res = await fetch(url, init);
          const text = await res.text();
          return res.ok ? `read: ${text.slice(0, 60)}` : `refused ${res.status}`;
        } catch {
          return "blocked";
        }
      };
      return {
        api: await tryRead(`/api/items/${o.id}`, { credentials: "include" }),
        apiData: await tryRead(`/api/items/${o.id}/data`, { credentials: "include" }),
        forgedLink: await tryRead(`/s/${o.id}.not-the-secret/_data`),
        ownLinkSecret: await tryRead(`/s/${o.id}.${location.pathname.split("/")[2]!.split(".")[1]}/_data`),
        traversal: await tryRead(`./../../s/${o.id}/_data`),
        encoded: await tryRead(`./..%2F..%2Fapi%2Fitems%2F${o.id}`),
      };
    }, other);
    expect(r.api).toBe("blocked");
    expect(r.apiData).toBe("blocked");
    for (const k of ["forgedLink", "ownLinkSecret", "traversal", "encoded"] as const) expect(r[k], k).toMatch(/^refused (400|403|404)$/);
    expect(JSON.stringify(r)).not.toContain("other secret");
  });

  test("can't read document.cookie", async ({ page }) => {
    await asLoggedInOwner(page);
    expect((await page.context().cookies()).some((c) => c.name === "ts_session")).toBe(true);
    for (const root of [app.cap, app.view]) {
      await page.goto(root);
      const r = await page.evaluate(() => {
        try {
          return `read:${document.cookie}`;
        } catch {
          return "threw";
        }
      });
      expect(r === "threw" || r === "read:").toBe(true);
    }
  });

  test("an SVG file can't run script on the control origin", async ({ page }) => {
    await asLoggedInOwner(page);
    const res = await page.goto(app.cap + "evil.svg");
    expect(res!.headers()["content-security-policy"]).toMatch(/^sandbox/);
    expect(res!.headers()["content-type"]).toMatch(/^image\/svg\+xml/);
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-api"))).not.toBeNull();
    const attrs = await page.evaluate(() => ({
      origin: document.documentElement.getAttribute("data-origin"),
      api: document.documentElement.getAttribute("data-api"),
      cookie: document.documentElement.getAttribute("data-cookie"),
    }));
    expect(attrs.origin).toBe("null");
    expect(attrs.api).toBe("blocked");
    expect(["threw", "read:"]).toContain(attrs.cookie);
  });

  test("Referrer-Policy keeps the capability out of Referer on third-party requests", async ({ page }) => {
    for (const root of [app.cap, app.view]) {
      third.requests.length = 0;
      await page.goto(root);
      // a subresource, a fetch, and a navigation by link
      await page.evaluate(async (origin) => {
        const img = new Image();
        img.src = `${origin}/pixel.png`;
        document.body.append(img);
        await new Promise((r) => (img.onload = img.onerror = r));
        await fetch(`${origin}/fetched`).catch(() => {});
        document.getElementById("leave")!.setAttribute("href", `${origin}/navigated`);
      }, third.origin);
      await Promise.all([page.waitForURL(`${third.origin}/navigated`), page.click("#leave")]);
      const urls = third.requests.map((r) => r.url);
      expect(urls).toEqual(expect.arrayContaining(["/pixel.png", "/fetched", "/navigated"]));
      for (const r of third.requests) expect(r.referer, r.url).toBeUndefined();
    }
  });
});
