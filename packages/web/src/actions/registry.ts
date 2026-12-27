// What an action is, and the context it runs in. Every user action is defined
// once (actions/*.ts) and serves its button, its menu item, its key and ⌘K.
//
// The context: where we are and who's signed in (read live), plus what the
// current page puts in it (the open document, the dashboard's filters). A
// button or menu on a page passes its own part (a card passes its item), so it
// never waits on the store; ⌘K and the keys read the store.

import type { LinkAccess } from "@gunk/shared";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { DashView } from "../lib/dashView";
import type { IconName } from "../ui/icons";
import { getMe, type Me } from "../lib/me";
import { currentPath, type Match, matchPath } from "../lib/router";

export type ItemView = "Document" | "App" | "Split";
export type ItemDrawer = "files" | "history" | "comments" | "agent";
export type Lifecycle = "all" | "pinned" | "expiring";

/** What the item page's bar does; only there. */
export type ItemPageUi = {
  files: number;
  drawer: ItemDrawer | null;
  side: boolean;
  /** null: no app to show. */
  view: ItemView | null;
  /** The app's capability root, once it has one. */
  root: string | null;
  setDrawer(d: ItemDrawer | null): void;
  /** Open comment threads, for the Comments button. */
  comments: number;
  /** The reader may comment here: ⌘⌥M is offered. */
  canComment: boolean;
  /** Opens the composer on the body's selection; false when nothing is selected. */
  comment(): boolean;
  /** The agent is on for this user (a model key is set): its drawer and ⌘K Ask are offered. */
  agent: boolean;
  /** Sends `text` to this item's agent conversation and opens its drawer. */
  ask(text: string): void;
  setSide(open: boolean): void;
  setView(v: ItemView): void;
  open(panel: "share" | "details" | "install"): void;
  rename(): void;
};

/** The document an action is about: the open one, or a dashboard card's. */
export type ItemSubject = {
  id: string;
  title: string;
  pinned: boolean;
  expiresAt: string | null;
  linkAccess: LinkAccess;
  hasIndexHtml: boolean;
  /** May share and delete. */
  manage: boolean;
  /** May retitle, pin, tag. */
  editMeta: boolean;
  /** Shows a change (optimistic, then the server's). */
  patch(p: { pinned: boolean; expiresAt: string | null }): void;
  /** After a delete. */
  removed(): void;
  page?: ItemPageUi;
};

export type DashboardPart = {
  /** New items go to this team (the switcher's filter). */
  team: string | null;
  life: Lifecycle;
  setLife(l: Lifecycle): void;
  view: DashView;
  setView(v: DashView): void;
  filtered: boolean;
  clearFilters(): void;
};

export type Parts = { item?: ItemSubject; dashboard?: DashboardPart };
export type ActionContext = Parts & {
  route: Match;
  me: Me | null;
  /** What ⌘K's "Ask: …" row asks (agent.ask). */
  ask?: string;
};

export type Action = {
  id: string;
  title: string | ((ctx: ActionContext) => string);
  icon: IconName | ((ctx: ActionContext) => IconName);
  /** "mod+k": ⌘ or Ctrl, then K. */
  keys?: string;
  /** "item": about this document, listed first. */
  group?: "item" | "create" | "view" | "go";
  /** Words that find it besides its title. */
  keywords?: readonly string[];
  /** Shown in menus as a tooltip. */
  hint?: string;
  danger?: boolean;
  /** Not in ⌘K's list until searched for (rarely wanted, or a place to go). */
  quiet?: boolean;
  /** Not in ⌘K at all (⌘K itself). */
  hidden?: boolean;
  /** Does it apply here? Menus leave it out; ⌘K and keys skip it. */
  when?(ctx: ActionContext): boolean;
  /** May it run now? Menus show it disabled; ⌘K and keys skip it. */
  enabled?(ctx: ActionContext): boolean;
  run(ctx: ActionContext): void | Promise<void>;
};

export function defineAction(a: Action): Action {
  return a;
}

export const titleOf = (a: Action, ctx: ActionContext) => (typeof a.title === "string" ? a.title : a.title(ctx));
export const iconOf = (a: Action, ctx: ActionContext) => (typeof a.icon === "string" ? a.icon : a.icon(ctx));

function test(f: ((ctx: ActionContext) => boolean) | undefined, ctx: ActionContext, a: Action, what: string): boolean {
  try {
    return f ? f(ctx) : true;
  } catch (e) {
    console.error(`${a.id}: ${what} failed`, e);
    return false;
  }
}
export const applies = (a: Action, ctx: ActionContext) => test(a.when, ctx, a, "when");
export const allowed = (a: Action, ctx: ActionContext) => test(a.enabled, ctx, a, "enabled");
/** What ⌘K and keys offer: applies and may run. */
export const offered = (a: Action, ctx: ActionContext) => applies(a, ctx) && allowed(a, ctx);

// ---------------------------------------------------------------------------
// The context the app keeps current

const parts: Parts = {};
const owners: { [K in keyof Parts]?: object } = {};
const listeners = new Set<() => void>();

export function currentContext(extra?: Partial<ActionContext>): ActionContext {
  return { route: matchPath(currentPath()), me: getMe(), ...parts, ...extra };
}

export function subscribeContext(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

function emit() {
  for (const l of listeners) l();
}

/** A page's part of the context, kept current on every render and dropped when it unmounts. */
export function useActionPart<K extends keyof Parts>(key: K, value: Parts[K]): void {
  const owner = useRef({});
  useLayoutEffect(() => {
    owners[key] = owner.current;
    parts[key] = value;
    emit();
  });
  useLayoutEffect(() => () => {
    if (owners[key] !== owner.current) return;
    delete owners[key];
    delete parts[key];
    emit();
  }, []);
}
