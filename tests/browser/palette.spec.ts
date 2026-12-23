// ⌘K: documents and actions in one list (packages/web/src/ui/Palette.tsx, actions/).

import { expect, test } from "@playwright/test";
import { api, base, logIn } from "./env";

const meta = async (id: string) => (await api().json("GET", `/api/items/${id}?body=0&data=0`)).item;

test("⌘K lists actions and documents, and > narrows to actions", async ({ page, context }) => {
  await logIn(context);
  const title = `Palette ${crypto.randomUUID().slice(0, 8)}`;
  await api().create({ title });
  await page.goto(base() + "/_/");
  await expect(page.locator(".card").first()).toBeVisible();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  await expect(input).toBeFocused();
  const list = page.getByRole("listbox", { name: "Results" });
  // Empty: making things first, then documents. Nothing about a document: none is open.
  await expect(list.getByRole("option").first()).toHaveText("New note");
  await expect(list.getByRole("option", { name: title })).toBeVisible();
  await expect(list.getByRole("option", { name: "Pin", exact: true })).toHaveCount(0);

  await input.fill(title);
  await expect(list.getByRole("option").first()).toHaveText(title);
  await input.fill(">");
  await expect(list.getByRole("option", { name: "Log out" })).toBeVisible();
  await expect(list.getByRole("option", { name: title })).toHaveCount(0);
  await input.fill("> pin");
  await expect(list.getByRole("option")).toHaveText(["Show pinned items"]);
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("radio", { name: "Pinned" })).toHaveAttribute("aria-checked", "true");
});

test("⌘K on a document: its actions first; pin, share and delete from there", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: `Palette doc ${crypto.randomUUID().slice(0, 8)}`, body: "Body text" });
  await page.goto(`${base()}/_/items/${item.id}`);
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("Body text");
  await editor.click();

  // From inside the editor.
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  await expect(input).toBeFocused();
  const options = page.getByRole("listbox", { name: "Results" }).getByRole("option");
  await expect(options.first()).toHaveText("Share");
  await expect(options.filter({ hasText: item.title })).toHaveCount(0);

  // A strong title match puts the action first; Enter runs it.
  await input.fill("pin");
  await expect(options.first()).toHaveText("Pin");
  await input.press("Enter");
  await expect.poll(async () => (await meta(item.id)).pinned).toBe(true);
  await expect(page.getByRole("button", { name: "Expiry and tags" })).toHaveClass(/is-on/);
  await page.keyboard.press("Control+k");
  await input.fill("pin");
  await expect(options.first()).toHaveText("Unpin");
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+k");
  await input.fill("share");
  await input.press("Enter");
  await expect(page.locator(".share-pop")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".share-pop")).toBeHidden();

  // Delete still asks first.
  await page.keyboard.press("Control+k");
  await input.fill(">delete");
  await input.press("Enter");
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Delete");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  expect((await meta(item.id)).id).toBe(item.id);
});

test("an action's key works from the editor, and the bar's buttons still run theirs", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: "Palette keys", body: "Body" });
  await page.goto(`${base()}/_/items/${item.id}`);
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("Body");
  await editor.click();
  const side = page.locator(".pane-side");
  await page.keyboard.press("Control+\\");
  await expect(side).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.press("Control+\\");
  await expect(side).toBeHidden();

  await page.getByRole("button", { name: "History" }).click();
  await expect(page.locator(".drawer")).toHaveAttribute("aria-label", "History");
  await page.getByRole("button", { name: "Files" }).click();
  await expect(page.locator(".drawer")).toHaveAttribute("aria-label", "Files");

  // ⌘K shows the key beside its action.
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Find or run a command" }).fill("preview");
  await expect(page.getByRole("option", { name: "Show preview" }).locator("kbd")).toHaveText(/\\/);
});

test("⌘K leaves out an action that doesn't apply here", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: "Palette elsewhere" });
  // No document is open on the dashboard: a card's actions are its menu's, not ⌘K's.
  await page.goto(base() + "/_/");
  await expect(page.locator(".card").first()).toBeVisible();
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  await input.fill(">delete");
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.getByText("No matches")).toBeVisible();
  await page.keyboard.press("Escape");
  // And the card's own menu still has it.
  const card = page.locator(".card", { hasText: item.title });
  await card.hover();
  await card.getByRole("button", { name: /^Actions for / }).click();
  await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
});

test("Rename and New note from ⌘K take the focus they need", async ({ page, context }) => {
  await logIn(context);
  const { item } = await api().create({ title: "Palette rename", body: "Body" });
  await page.goto(`${base()}/_/items/${item.id}`);
  const editor = page.locator(".cm-content");
  await expect(editor).toContainText("Body");
  await editor.click();
  const input = page.getByRole("combobox", { name: "Find or run a command" });
  await page.keyboard.press("Control+k");
  await input.fill("rename");
  await input.press("Enter");
  const title = page.getByRole("textbox", { name: "Title" });
  await expect(title).toBeFocused();
  await page.keyboard.type("Renamed by palette");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await meta(item.id)).title).toBe("Renamed by palette");

  await page.keyboard.press("Control+k");
  await input.fill("new note");
  await input.press("Enter");
  await expect(page).not.toHaveURL(new RegExp(item.id));
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Untitled");
  await page.keyboard.type("Typed straight in");
  await page.keyboard.press("Enter");
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await expect.poll(async () => (await meta(id)).title).toBe("Typed straight in");
});
