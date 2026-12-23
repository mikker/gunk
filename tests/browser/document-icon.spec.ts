import { expect, test } from "@playwright/test";
import { formatReference } from "@gunk/shared";
import { api, base, logIn } from "./env";

test.use({ viewport: { width: 1100, height: 740 } });

test("save every emoji preset and a pasted symbol with a variation selector", async ({ page, context }) => {
  await logIn(context);
  const client = api();
  const { item } = await client.create({ title: "Emoji presets" });
  await page.goto(`${base()}/_/items/${item.id}`);
  const trigger = page.locator(".doc-trigger");
  await trigger.click();
  const picker = page.locator(".doc-picker");
  await picker.getByText("Emoji", { exact: true }).click();
  const presets = await picker.locator("button.emoji").allTextContents();
  expect(presets).toEqual(expect.arrayContaining(["⭐️", "☕️"]));

  const input = picker.getByLabel("Paste emoji");
  await input.fill("🚀\uFE0F");
  await input.press("Enter");
  await expect(trigger).toHaveText("🚀\uFE0F");
  await page.reload();
  await expect(trigger).toHaveText("🚀\uFE0F");

  for (const value of presets) {
    const icon = { kind: "emoji", value };
    const result = await client.json("PATCH", `/api/items/${item.id}`, { icon });
    expect(result.item.icon).toEqual(icon);
  }
});

test("choose, persist and remove document icons", async ({ page, context }) => {
  await logIn(context);
  const shots = process.env.GUNK_ICON_SHOTS;
  const { item } = await api().create({ title: "Island field notes", body: "## Saturday\n\nMeet at the pier before lunch. Bring binoculars." });
  const url = `${base()}/_/items/${item.id}`;
  await page.goto(url);
  const trigger = page.getByRole("button", { name: "Change document icon" });
  const picker = page.locator(".doc-picker");
  await trigger.click();
  const rocket = picker.getByRole("button", { name: "rocket", exact: true });
  await expect(rocket).toBeVisible();
  if (shots) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${shots}/picker.png` });
  }
  await picker.getByLabel("Search icons").fill("rocket");
  await rocket.click();
  await expect(trigger.locator(".phosphor")).toBeVisible();
  await page.reload();
  await expect(page.locator(".crumb-here .phosphor")).toBeVisible();
  await trigger.click();
  await expect(rocket).toHaveAttribute("aria-pressed", "true");
  await picker.getByText("Emoji", { exact: true }).click();
  await picker.getByRole("button", { name: "🐙" }).click();
  await expect(trigger).toHaveText("🐙");
  await page.reload();
  await expect(page.locator(".crumb-here .emoji")).toHaveText("🐙");
  await page.goto(`${base()}/_/`);
  await expect(page.locator(".card-title").filter({ hasText: item.title }).locator(".emoji")).toHaveText("🐙");
  await page.locator(".palette-trigger").click();
  await page.getByRole("combobox").fill(item.title);
  await expect(page.locator("#palette-list .emoji")).toHaveText("🐙");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url);
  const buffer = await trigger.screenshot();
  await trigger.click();
  await picker.locator("input[type=file]").setInputFiles({ name: "octopus.png", mimeType: "image/png", buffer });
  await expect(trigger.locator("img")).toBeVisible();
  await page.reload();
  await expect(trigger.locator("img")).toHaveJSProperty("naturalWidth", 24);
  await trigger.click();
  await picker.getByText("Remove").click();
  await expect(trigger.locator("svg")).toBeVisible();
  await page.reload();
  await expect(trigger.locator("svg")).toBeVisible();
});

test("show the target icon in previews and live documents", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: "Ferry timetable", body: "Departures at 10:30 and 14:00." });
  await page.goto(`${base()}/_/items/${item.id}`);
  await page.locator(".doc-trigger").click();
  await page.getByRole("button", { name: "calendar", exact: true }).click();
  await expect(page.locator(".doc-trigger .phosphor")).toBeVisible();
  const { item: source } = await api().create({ title: "Weekend on the island", body: [
    "## Across the harbour", formatReference(item.id, item.title, "preview"),
    formatReference(item.id, item.title, "embed"), "Bring coffee for the crossing.",
  ].join("\n\n") });
  await page.goto(`${base()}/_/items/${source.id}`);
  for (const host of [".md-preview", ".embed-header"]) {
    await expect(page.locator(`${host} .phosphor`)).toHaveCSS("font-family", "DocumentPhosphor");
  }
  const shots = process.env.GUNK_ICON_SHOTS;
  if (shots) await page.screenshot({ path: `${shots}/references.png` });
});
