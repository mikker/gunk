import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

test("large embed applies only edits after the fallback snapshot", async ({ page, context }) => {
  await logIn(context);
  const client = api();
  const tail = "\n\n" + "x".repeat(256 * 1024);
  const { item: target } = await client.create({ body: "START" + tail });
  const { item } = await client.create({ body: formatReference(target.id, "Target", "embed") });
  const path = `/api/items/${target.id}`;
  const insert = (letter: string) => client.json("POST", `${path}/text/patch`, {
    oldText: "START", newText: `${letter} START`,
  });

  // Keep the same writer on both sides of the GET so the throttle would
  // otherwise combine A (already in the snapshot) with B (not yet in it).
  await page.route(url => url.pathname === path && url.search === "?data=0", async route => {
    await insert("A");
    const response = await route.fetch();
    await insert("B");
    await route.fulfill({ response });
  }, { times: 1 });
  await page.goto(`${base()}/_/items/${item.id}`);
  const first = page.locator(".md-embed .embed-body p").first();
  await expect(first).toHaveText("A B START");
  expect(await client.text(target.id)).toBe("A B START" + tail);
  await insert("C");
  await expect(first).toHaveText("A B C START");
  expect(await client.text(target.id)).toBe("A B C START" + tail);
});

test("inline hello separates edits before and after joining", async ({ page, context }) => {
  await logIn(context);
  const client = api();
  const { item: target } = await client.create({ body: "START" });
  const { item } = await client.create({ body: formatReference(target.id, "Target", "embed") });
  const path = `/api/items/${target.id}`;
  await page.route(`**${path}/open`, async route => {
    const response = await route.fetch();
    await client.json("POST", `${path}/text/patch`, { oldText: "START", newText: "A START" });
    await route.fulfill({ response });
  }, { times: 1 });
  const hello = page.waitForEvent("websocket", ws => ws.url().endsWith("/_ws?subscribe=text"))
    .then(ws => ws.waitForEvent("framereceived"));
  const [frame] = await Promise.all([hello, page.goto(`${base()}/_/items/${item.id}`)]);
  expect(JSON.parse(String(frame.payload))).toMatchObject({ type: "hello", text: "A START" });
  await client.json("POST", `${path}/text/patch`, { oldText: "START", newText: "B START" });
  await expect(page.locator(".md-embed .embed-body")).toHaveText("A B START");
});
