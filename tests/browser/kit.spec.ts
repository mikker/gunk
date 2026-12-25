// The UI kit (/_kit.css) styles an artifact page in the sandbox: a page that
// links it gets the kit's buttons and tokens; the same markup without it keeps
// the browser's defaults.

import { expect, test, type Page } from "@playwright/test";
import { api } from "./env";

const BODY = `<header class="toolbar"><h1>Groceries</h1><button id="add" class="primary">Add</button></header>
<main><button id="plain">Plain</button></main>`;

const WITH_KIT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kit</title>
<link rel="stylesheet" href="/_kit.css"></head><body>${BODY}</body></html>`;

const WITHOUT_KIT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>No kit</title></head><body>${BODY}</body></html>`;

type Look = { radius: string; display: string; height: string; primaryBg: string; plainBg: string; bodyFont: string; token: string };

async function look(page: Page): Promise<Look> {
  return page.evaluate(() => {
    const css = (id: string) => getComputedStyle(document.getElementById(id)!);
    return {
      radius: css("plain").borderTopLeftRadius,
      display: css("plain").display,
      height: css("plain").height,
      primaryBg: css("add").backgroundColor,
      plainBg: css("plain").backgroundColor,
      bodyFont: getComputedStyle(document.body).fontFamily,
      token: getComputedStyle(document.documentElement).getPropertyValue("--radius").trim(),
    };
  });
}

test("an artifact that links /_kit.css gets the kit's styles under the sandbox", async ({ page }) => {
  const a = api();
  const created = await a.create({ title: "Kit fixture", linkAccess: "read" });
  await a.putFile(created.item.id, "index.html", WITH_KIT, "text/html");
  await a.putFile(created.item.id, "bare.html", WITHOUT_KIT, "text/html");
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  // Through the owner capability (/c/) and the view link (/s/): both sandboxed, opaque origin.
  for (const root of [await a.open(created.item.id, "read"), created.viewUrl!]) {
    const sheet = page.waitForResponse((r) => new URL(r.url()).pathname === "/_kit.css");
    const res = await page.goto(root);
    expect(res!.headers()["content-security-policy"]).toMatch(/^sandbox /);
    const css = await sheet;
    expect(css.status()).toBe(200);
    expect(css.headers()["content-type"]).toBe("text/css; charset=utf-8");
    expect(await page.evaluate(() => self.origin)).toBe("null");
    const kit = await look(page);

    await page.goto(new URL("bare.html", root).href);
    const bare = await look(page);

    expect(kit.token).toBe("6px");
    expect(bare.token).toBe("");
    expect(kit.radius).toBe("6px");
    expect(kit.radius).not.toBe(bare.radius);
    expect(kit.display).toBe("inline-flex");
    expect(bare.display).not.toBe("inline-flex");
    expect(kit.height).not.toBe(bare.height);
    expect(kit.primaryBg).not.toBe(kit.plainBg);
    expect(bare.primaryBg).toBe(bare.plainBg);
    expect(kit.bodyFont).not.toBe(bare.bodyFont);
  }
  expect(errors).toEqual([]);
});
