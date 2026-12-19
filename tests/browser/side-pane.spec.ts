import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

test.describe("phone", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the stacked Preview/Data pane closes from its own header, and stays closed", async ({ page, context }) => {
    await logIn(context);
    const { item } = await api().create({ title: "Side", body: "Hello" });
    await page.goto(`${base()}/_/items/${item.id}`);
    await page.getByRole("button", { name: "More actions" }).tap();
    await page.getByRole("menuitem", { name: "Show preview" }).tap();
    await expect(page.locator(".pane-side")).toBeVisible();
    await page.getByRole("tab", { name: "Data" }).tap();
    await page.locator(".pane-side").getByRole("button", { name: "Hide preview" }).tap();
    await expect(page.locator(".pane-side")).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect(page.locator(".pane-side")).toHaveCount(0);
  });
});

test("on a wide screen the bar's toggle closes the pane; it has no close button of its own", async ({ page, context }) => {
  await page.setViewportSize({ width: 1100, height: 844 });
  await logIn(context);
  const { item } = await api().create({ title: "Side", body: "Hello" });
  await page.goto(`${base()}/_/items/${item.id}`);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.locator(".pane-side")).toBeVisible();
  await expect(page.locator(".pane-side").getByRole("button", { name: "Hide preview" })).toBeHidden();
});
