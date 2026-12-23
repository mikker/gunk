// Actions anywhere: ⌘K itself, making things, the dashboard's views, settings, the account.

import { Api } from "../lib/api";
import type { DashView } from "../lib/dashView";
import { setMe } from "../lib/me";
import { navigate } from "../lib/router";
import { SECTION_ICONS, sections } from "../lib/settings";
import { preloadTemplate, TEMPLATES } from "../lib/templates";
import { isCreating, newFromTemplate, newNote } from "./create";
import { togglePalette } from "./palette";
import { type ActionContext, defineAction, type Lifecycle } from "./registry";

const dash = (ctx: ActionContext) => ctx.route.name === "dashboard" && !!ctx.dashboard;
const life = (value: Lifecycle, title: string, icon: "files" | "pin" | "hourglass") =>
  defineAction({
    id: `dashboard.${value}`,
    title,
    icon,
    group: "view",
    quiet: true,
    keywords: ["filter"],
    when: (ctx) => dash(ctx) && ctx.dashboard!.life !== value,
    run: (ctx) => ctx.dashboard?.setLife(value),
  });

const layout = (value: DashView, title: string, icon: "grid" | "list") =>
  defineAction({
    id: `dashboard.view.${value}`,
    title,
    icon,
    group: "view",
    quiet: true,
    keywords: ["layout", "view", value === "list" ? "rows" : "cards"],
    when: (ctx) => dash(ctx) && ctx.dashboard!.view !== value,
    run: (ctx) => ctx.dashboard?.setView(value),
  });

export const appActions = [
  defineAction({
    id: "app.palette",
    title: "Search or run a command",
    icon: "search",
    keys: "mod+k",
    hidden: true,
    when: (ctx) => !!ctx.me,
    run: () => togglePalette(),
  }),
  defineAction({
    id: "note.new",
    title: "New note",
    icon: "plus",
    group: "create",
    keywords: ["create", "document"],
    when: (ctx) => !!ctx.me,
    enabled: () => !isCreating(),
    run: (ctx) => newNote(ctx.dashboard?.team),
  }),
  ...TEMPLATES.map((t) =>
    defineAction({
      id: `template.${t.name}`,
      title: `New ${t.title.toLowerCase()}`,
      icon: "canvas",
      group: "create",
      hint: t.description,
      keywords: ["create", "template", "app"],
      when: (ctx) => !!ctx.me,
      enabled: () => !isCreating(),
      run: (ctx) => {
        preloadTemplate(t.name);
        return newFromTemplate(t.name, ctx.dashboard?.team);
      },
    }),
  ),
  life("all", "Show all items", "files"),
  life("pinned", "Show pinned items", "pin"),
  life("expiring", "Show expiring items", "hourglass"),
  layout("grid", "Show as grid", "grid"),
  layout("list", "Show as list", "list"),
  defineAction({
    id: "dashboard.clearFilters",
    title: "Clear filters",
    icon: "close",
    group: "view",
    when: (ctx) => dash(ctx) && ctx.dashboard!.filtered,
    run: (ctx) => ctx.dashboard?.clearFilters(),
  }),
  defineAction({
    id: "app.home",
    title: "All items",
    icon: "files",
    group: "go",
    quiet: true,
    keywords: ["home", "dashboard"],
    when: (ctx) => !!ctx.me && ctx.route.name !== "dashboard",
    run: () => navigate("/"),
  }),
  defineAction({
    id: "app.settings",
    title: "Settings",
    icon: "settings",
    group: "go",
    quiet: true,
    when: (ctx) => !!ctx.me,
    run: () => navigate("/settings"),
  }),
  // Each settings page you may see: the admin's only for admins.
  ...(["profile", "tokens", "agent", "teams", "users", "invites", "org"] as const).map((id) =>
    defineAction({
      id: `settings.${id}`,
      title: (ctx) => `Settings: ${(ctx.me && sections(ctx.me).find((s) => s.id === id)?.label) ?? id}`,
      icon: SECTION_ICONS[id],
      group: "go",
      quiet: true,
      when: (ctx) => !!ctx.me && sections(ctx.me).some((s) => s.id === id),
      run: () => navigate(`/settings/${id}`),
    }),
  ),
  defineAction({
    id: "app.logout",
    title: "Log out",
    icon: "logout",
    group: "go",
    quiet: true,
    keywords: ["sign out"],
    when: (ctx) => !!ctx.me,
    run: async () => {
      await Api.logout().catch(() => {});
      setMe(null);
    },
  }),
];
