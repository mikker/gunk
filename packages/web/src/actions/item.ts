// Actions on a document: the open one (the item page's bar), or a dashboard card's (its menu).

import { Api, linkUrl, openBest } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { navigate } from "../lib/router";
import { confirmDialog, toast, toastError } from "../ui/kit";
import { type ActionContext, defineAction, type ItemPageUi, type ItemSubject, type ItemView } from "./registry";

const item = (ctx: ActionContext): ItemSubject => ctx.item!;
const page = (ctx: ActionContext): ItemPageUi => ctx.item!.page!;
const onPage = (ctx: ActionContext) => !!ctx.item?.page;
const has = (ctx: ActionContext) => !!ctx.item;

async function copyLink(id: string, kind: "view" | "edit") {
  try {
    const { item: meta } = await Api.get(id);
    const url = linkUrl(kind === "view" ? meta.viewToken : meta.editToken);
    if (!url) return toast("This item isn't shared.");
    toast((await copyText(url)) ? `${kind === "view" ? "View" : "Edit"} link copied` : `Couldn't copy. The link is ${url}`);
  } catch (e) {
    toastError(e);
  }
}

const view = (mode: ItemView, title: string, icon: "doc" | "app" | "panel") =>
  defineAction({
    id: `item.view.${mode.toLowerCase()}`,
    title,
    icon,
    group: "item",
    quiet: true,
    when: (ctx) => onPage(ctx) && page(ctx).view !== null && page(ctx).view !== mode,
    run: (ctx) => page(ctx).setView(mode),
  });

export const itemActions = [
  defineAction({
    id: "item.share",
    title: "Share",
    icon: "share",
    group: "item",
    keywords: ["link", "access", "private", "team", "transfer"],
    when: onPage,
    run: (ctx) => page(ctx).open("share"),
  }),
  defineAction({
    id: "item.details",
    title: "Details & files",
    icon: "files",
    group: "item",
    // A card's: an app's card opens the app, so this is the way to its page.
    when: (ctx) => has(ctx) && !onPage(ctx) && item(ctx).hasIndexHtml,
    run: (ctx) => navigate(`/items/${item(ctx).id}`),
  }),
  defineAction({
    id: "item.pin",
    title: (ctx) => (ctx.item?.pinned ? "Unpin" : "Pin"),
    icon: "pin",
    group: "item",
    keywords: ["keep", "forever"],
    when: has,
    enabled: (ctx) => item(ctx).editMeta,
    run: async (ctx) => {
      const it = item(ctx);
      const pinned = !it.pinned;
      it.patch({ pinned, expiresAt: pinned ? null : it.expiresAt });
      try {
        const r = await Api.patch(it.id, pinned ? { pinned: true, ttl: null } : { pinned: false });
        it.patch({ pinned: r.item.pinned, expiresAt: r.item.expiresAt });
      } catch (e) {
        it.patch({ pinned: it.pinned, expiresAt: it.expiresAt });
        toastError(e);
      }
    },
  }),
  defineAction({
    id: "item.copyViewLink",
    title: "Copy view link",
    icon: "link",
    group: "item",
    when: has,
    enabled: (ctx) => item(ctx).manage && item(ctx).linkAccess !== "none",
    run: (ctx) => copyLink(item(ctx).id, "view"),
  }),
  defineAction({
    id: "item.copyEditLink",
    title: "Copy edit link",
    icon: "pencil",
    group: "item",
    when: has,
    enabled: (ctx) => item(ctx).manage && item(ctx).linkAccess === "write",
    run: (ctx) => copyLink(item(ctx).id, "edit"),
  }),
  defineAction({
    id: "item.rename",
    title: "Rename",
    icon: "pencil",
    group: "item",
    keywords: ["title"],
    when: (ctx) => onPage(ctx) && item(ctx).editMeta,
    run: (ctx) => page(ctx).rename(),
  }),
  defineAction({
    id: "item.expiry",
    title: "Expiry and tags",
    icon: "hourglass",
    group: "item",
    keywords: ["ttl", "expire", "tag"],
    when: (ctx) => onPage(ctx) && item(ctx).editMeta,
    run: (ctx) => page(ctx).open("details"),
  }),
  defineAction({
    id: "item.files",
    title: (ctx) => (ctx.item?.page?.files ? `Files (${ctx.item.page.files})` : "Files"),
    icon: "files",
    group: "item",
    keywords: ["upload", "attachments"],
    when: onPage,
    run: (ctx) => page(ctx).setDrawer(page(ctx).drawer === "files" ? null : "files"),
  }),
  defineAction({
    id: "item.history",
    title: "History",
    icon: "history",
    group: "item",
    keywords: ["versions", "restore"],
    when: onPage,
    run: (ctx) => page(ctx).setDrawer(page(ctx).drawer === "history" ? null : "history"),
  }),
  defineAction({
    id: "item.comments",
    title: (ctx) => (ctx.item?.page?.comments ? `Comments (${ctx.item.page.comments})` : "Comments"),
    icon: "comment",
    group: "item",
    keywords: ["discuss", "review", "notes", "threads"],
    when: onPage,
    run: (ctx) => page(ctx).setDrawer(page(ctx).drawer === "comments" ? null : "comments"),
  }),
  defineAction({
    id: "item.comment",
    title: "Comment on selection",
    icon: "comment",
    group: "item",
    keys: "mod+alt+m",
    quiet: true,
    when: (ctx) => onPage(ctx) && page(ctx).canComment,
    run: (ctx) => {
      if (!page(ctx).comment()) toast("Select some text to comment on.");
    },
  }),
  defineAction({
    id: "item.agent",
    title: "Agent",
    icon: "sparkle",
    group: "item",
    keys: "mod+j",
    keywords: ["ask", "ai", "assistant", "chat", "edit"],
    when: (ctx) => onPage(ctx) && page(ctx).agent,
    run: (ctx) => page(ctx).setDrawer(page(ctx).drawer === "agent" ? null : "agent"),
  }),
  defineAction({
    id: "agent.ask",
    title: (ctx) => `Ask: ${ctx.ask ?? ""}`,
    icon: "sparkle",
    group: "item",
    // Only as ⌘K's last row, with what was typed (rows.ts).
    hidden: true,
    when: (ctx) => onPage(ctx) && page(ctx).agent,
    enabled: (ctx) => !!ctx.ask?.trim(),
    run: (ctx) => page(ctx).ask(ctx.ask!.trim()),
  }),
  defineAction({
    id: "item.preview",
    title: (ctx) => (ctx.item?.page?.side ? "Hide preview" : "Show preview"),
    icon: "panel",
    group: "item",
    keys: "mod+\\",
    keywords: ["data", "side", "pane"],
    when: onPage,
    run: (ctx) => page(ctx).setSide(!page(ctx).side),
  }),
  view("Document", "Show document", "doc"),
  view("App", "Show app", "app"),
  view("Split", "Show document and app", "panel"),
  defineAction({
    id: "item.install",
    title: "Add to Home Screen",
    icon: "phone",
    group: "item",
    quiet: true,
    keywords: ["install", "phone", "qr"],
    when: (ctx) => onPage(ctx) && item(ctx).hasIndexHtml,
    run: (ctx) => page(ctx).open("install"),
  }),
  defineAction({
    id: "item.open",
    title: (ctx) => (ctx.item?.hasIndexHtml ? "Open app" : "Open page"),
    icon: "external",
    group: "item",
    // On its page, the app's own link (with the capability it already holds) is the bar's.
    when: (ctx) => has(ctx) && (!onPage(ctx) || (item(ctx).hasIndexHtml && !!page(ctx).root)),
    run: async (ctx) => {
      const root = ctx.item?.page?.root;
      if (root) return void window.open(root, "_blank", "noopener");
      // Opened synchronously so the popup isn't blocked, then pointed at the capability.
      const w = window.open("about:blank", "_blank");
      try {
        const { url } = await openBest(item(ctx).id);
        if (w) {
          w.opener = null;
          w.location.href = url;
        } else window.location.href = url;
      } catch (e) {
        w?.close();
        toastError(e);
      }
    },
  }),
  defineAction({
    id: "item.fork",
    title: "Fork",
    icon: "fork",
    group: "item",
    keywords: ["copy", "duplicate", "clone", "remix"],
    when: has,
    run: async (ctx) => {
      try {
        const { item: fork } = await Api.fork(item(ctx).id);
        navigate(`/items/${fork.id}`);
        toast("Forked");
      } catch (e) {
        toastError(e);
      }
    },
  }),
  defineAction({
    id: "item.delete",
    title: "Delete",
    icon: "trash",
    group: "item",
    danger: true,
    keywords: ["remove"],
    when: has,
    enabled: (ctx) => item(ctx).manage,
    run: async (ctx) => {
      const it = item(ctx);
      const ok = await confirmDialog({
        title: `Delete "${it.title || "Untitled"}"?`,
        body: "This deletes its body, data and files for good. Its links stop working.",
        confirm: "Delete",
        danger: true,
      });
      if (!ok) return;
      try {
        await Api.remove(it.id);
        it.removed();
        toast("Deleted");
      } catch (e) {
        toastError(e);
      }
    },
  }),
];
