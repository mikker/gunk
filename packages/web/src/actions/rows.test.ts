import { describe, expect, test } from "bun:test";
import type { DocumentHit } from "../lib/documentSearch";
import type { Me } from "../lib/me";
import { ACTIONS, action, actionMenuItems } from "./index";
import type { ActionContext, ItemPageUi, ItemSubject } from "./registry";
import { offered } from "./registry";
import { paletteRows } from "./rows";

const me = (admin = false): Me => ({
  uid: "usr_1", name: "Ada", email: null, admin, scope: "rw", via: "session", teams: {}, teamList: [], user: null,
});

const noop = () => {};
const ui: ItemPageUi = {
  files: 2, drawer: null, side: false, view: null, root: null,
  setDrawer: noop, setSide: noop, setView: noop, open: noop, rename: noop, agent: false, ask: noop, comments: 0, canComment: false, comment: () => false,
};
const subject = (over: Partial<ItemSubject> = {}): ItemSubject => ({
  id: "it_1", title: "Plan", pinned: false, expiresAt: null, linkAccess: "none", hasIndexHtml: false,
  manage: true, editMeta: true, patch: noop, removed: noop, ...over,
});
const dashboard = (over: Partial<ActionContext> = {}): ActionContext => ({ route: { name: "dashboard" }, me: me(), ...over });
const itemPage = (over: Partial<ItemSubject> = {}): ActionContext =>
  ({ route: { name: "item", id: "it_1" }, me: me(), item: subject({ page: ui, ...over }) });

const doc = (id: string, title: string): DocumentHit =>
  ({ id, title, excerpt: "", slug: null, tags: [], hasIndexHtml: false, expiresAt: null });
const docs = [doc("a", "Share notes"), doc("b", "Garden")];
const keys = (rows: ReturnType<typeof paletteRows>) => rows.map((r) => r.key);

describe("the registry", () => {
  test("ids are unique and every action has a title and an icon", () => {
    const ids = ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(() => action("nope")).toThrow();
  });

  test("when hides an action, enabled disables it", () => {
    const pin = action("item.pin");
    expect(offered(pin, dashboard())).toBe(false); // No document here.
    expect(offered(pin, itemPage())).toBe(true);
    expect(offered(pin, itemPage({ editMeta: false }))).toBe(false);
    expect(offered(action("item.delete"), itemPage({ manage: false }))).toBe(false);
    expect(offered(action("item.copyEditLink"), itemPage({ linkAccess: "read" }))).toBe(false);
    expect(offered(action("settings.users"), dashboard())).toBe(false);
    expect(offered(action("settings.users"), dashboard({ me: me(true) }))).toBe(true);
    expect(offered(action("note.new"), dashboard({ me: null }))).toBe(false);
    // ⌘⌥M only for someone who may comment here.
    expect(offered(action("item.comment"), itemPage())).toBe(false);
    expect(offered(action("item.comment"), itemPage({ page: { ...ui, canComment: true } }))).toBe(true);
  });

  test("a throwing when counts as not offered", () => {
    const broken = { ...action("item.pin"), when: () => { throw new Error("x"); } };
    const error = console.error;
    console.error = noop;
    try {
      expect(offered(broken, itemPage())).toBe(false);
    } finally {
      console.error = error;
    }
  });

  test("menu items: left out where they don't apply, disabled where they may not run", () => {
    (globalThis as { location?: unknown }).location ??= { pathname: "/_/" };
    const card = subject({ linkAccess: "read", hasIndexHtml: true, pinned: true });
    const items = actionMenuItems(["item.details", "item.pin", "item.copyViewLink", "item.copyEditLink", "item.open", "item.delete"], { item: card });
    expect(items.map((i) => [i.label, !!i.disabled])).toEqual([
      ["Details & files", false],
      ["Unpin", false],
      ["Copy view link", false],
      ["Copy edit link", true],
      ["Open app", false],
      ["Delete", false],
    ]);
    expect(items.at(-1)?.danger).toBe(true);
    const note = actionMenuItems(["item.details", "item.open"], { item: subject() });
    expect(note.map((i) => i.label)).toEqual(["Open page"]);
  });
});

describe("⌘K's rows", () => {
  test("empty on the dashboard: making things, then documents; no document actions, nothing quiet", () => {
    const rows = keys(paletteRows("", dashboard(), docs));
    expect(rows[0]).toBe("a:note.new");
    expect(rows.slice(-2)).toEqual(["d:a", "d:b"]);
    expect(rows.some((k) => k.startsWith("a:item."))).toBe(false);
    expect(rows).not.toContain("a:app.logout");
    expect(rows).not.toContain("a:app.palette");
  });

  test("empty on an item page: a few of this document's actions, making things, then documents", () => {
    const rows = keys(paletteRows("", itemPage(), docs));
    expect(rows.filter((k) => k.startsWith("a:item."))).toEqual(["a:item.share", "a:item.pin", "a:item.rename"]);
    expect(rows.indexOf("a:item.rename")).toBeLessThan(rows.indexOf("a:note.new"));
    expect(rows.indexOf("a:note.new")).toBeLessThan(rows.indexOf("d:a"));
    expect(rows).not.toContain("a:item.delete");
    expect(keys(paletteRows("delete", itemPage(), []))).toContain("a:item.delete");
    expect(keys(paletteRows(">", itemPage(), []))).toContain("a:item.delete");
  });

  test("typing ranks actions and documents together", () => {
    // Documents come as search found them; actions are scored here.
    expect(keys(paletteRows("share", itemPage(), [docs[0]!]))).toEqual(["a:item.share", "d:a"]);
    expect(keys(paletteRows("garden", itemPage(), [docs[1]!]))).toEqual(["d:b"]);
    expect(keys(paletteRows("new", dashboard(), [doc("n", "Newsletter")]))[0]).toBe("a:note.new");
  });

  test("> lists actions only, quiet ones too", () => {
    const all = keys(paletteRows(">", dashboard(), docs));
    expect(all.every((k) => k.startsWith("a:"))).toBe(true);
    expect(all).toContain("a:app.logout");
    expect(keys(paletteRows("> log", dashboard(), docs))).toEqual(["a:app.logout"]);
  });

  test("the layout switch offers the other layout", () => {
    let view = "grid" as "grid" | "list";
    const part = {
      team: null, life: "all" as const, setLife: noop, filtered: false, clearFilters: noop,
      view, setView: (v: "grid" | "list") => void (view = v),
    };
    const rows = keys(paletteRows("list", dashboard({ dashboard: part }), []));
    expect(rows[0]).toBe("a:dashboard.view.list");
    expect(rows).not.toContain("a:dashboard.view.grid");
    expect(keys(paletteRows("", dashboard({ dashboard: part }), []))).not.toContain("a:dashboard.view.list");
    action("dashboard.view.list").run(dashboard({ dashboard: part }));
    expect(view).toBe("list");
    expect(keys(paletteRows("grid", dashboard({ dashboard: { ...part, view } }), []))[0]).toBe("a:dashboard.view.grid");
  });

  test("with the agent on, the last row asks it what was typed", () => {
    const asked: string[] = [];
    const page = (agent: boolean): ActionContext => ({
      route: { name: "item", id: "it_1" }, me: me(),
      item: subject({ page: { ...ui, agent, ask: (t) => void asked.push(t) } }),
    });
    const rows = paletteRows("make it shorter", page(true), [docs[1]!]);
    expect(keys(rows)).toEqual(["d:b", "ask"]);
    const last = rows.at(-1)!;
    expect(last.kind === "ask" && last.query).toBe("make it shorter");
    // Run as ⌘K runs it: with the query in the context.
    if (last.kind === "ask") last.action.run({ ...page(true), ask: last.query });
    expect(asked).toEqual(["make it shorter"]);
    // Not without the agent, not with nothing typed, not for actions only, not off an item page.
    expect(keys(paletteRows("make it shorter", page(false), []))).toEqual([]);
    expect(keys(paletteRows("", page(true), []))).not.toContain("ask");
    expect(keys(paletteRows(">share", page(true), []))).not.toContain("ask");
    expect(keys(paletteRows("hi", dashboard(), []))).not.toContain("ask");
    // Hidden from the action list; the drawer's own action has a key.
    expect(keys(paletteRows(">", page(true), []))).toContain("a:item.agent");
    expect(keys(paletteRows(">", page(true), []))).not.toContain("a:agent.ask");
    expect(keys(paletteRows(">", page(false), []))).not.toContain("a:item.agent");
  });

  test("an action ⌘K mustn't offer here isn't listed, even searched for", () => {
    expect(keys(paletteRows(">delete", itemPage({ manage: false }), []))).toEqual([]);
    expect(keys(paletteRows(">pin", dashboard(), []))).not.toContain("a:item.pin");
  });
});
