// A tiny history router for /_/*. The server falls back to /_/ for any app path.

import { relaunchItem } from "@gunk/shared";
import { hasUnsaved } from "./unsaved";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";

export const BASE = "/_";

type Listener = () => void;
const listeners = new Set<Listener>();

let entry = 0;
// A fresh object per history entry, including pushes after Back. Pages may
// associate transient view state with it without writing queries to disk.
type Entry = { y: number };
const positions = new Map<number, Entry>();
export function currentEntry(): Entry {
  let state = positions.get(entry);
  if (!state) positions.set(entry, state = { y: 0 });
  return state;
}
function saveScroll() {
  currentEntry().y = document.querySelector(".doc-scroll")?.scrollTop ?? scrollY;
}
function blocked() {
  if (!hasUnsaved()) return false;
  window.dispatchEvent(new Event("navigationblocked"));
  return true;
}

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  const url = path.startsWith(BASE) ? path : BASE + path;
  if (blocked()) return;
  saveScroll();
  if (opts.replace) history.replaceState({ entry }, "", url);
  else history.pushState({ entry: ++entry }, "", url);
  positions.delete(entry);
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  history.scrollRestoration = "manual";
  entry = history.state?.entry ?? 0;
  history.replaceState({ entry }, "");
  window.addEventListener("beforeunload", e => {
    if (hasUnsaved()) { e.preventDefault(); e.returnValue = true; }
  });
  window.addEventListener("popstate", e => {
    const next = e.state?.entry ?? 0;
    if (next === entry) return;
    if (blocked()) return history.go(entry - next);
    saveScroll();
    entry = next;
    for (const l of listeners) l();
  });
}

/** The feed and CodeMirror both grow after mount. Stop once reached or on user input. */
export function useRestoreScroll(selector: string) {
  useLayoutEffect(() => {
    const content = document.querySelector(selector);
    const viewport = document.querySelector(".doc-scroll") ?? document.scrollingElement;
    if (!content || !viewport) return;
    const y = currentEntry().y;
    const observer = new ResizeObserver(restore);
    function stop() {
      observer.disconnect();
      for (const event of events) removeEventListener(event, stop, true);
    }
    function restore() {
      if (!viewport) return;
      viewport.scrollTop = y;
      if (viewport.scrollTop >= y - 1) stop();
    }
    const events = ["wheel", "touchstart", "keydown", "pointerdown"];
    for (const event of events) addEventListener(event, stop, true);
    observer.observe(content);
    restore();
    return stop;
  }, [entry]);
}

/** The app path below /_ ("/", "/login", "/items/<id>"), with the query string. */
export function currentPath(): string {
  const p = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
  return p || "/";
}

export function useLocation(): { path: string; search: URLSearchParams } {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return { path: currentPath(), search: new URLSearchParams(location.search) };
}

export type Match =
  | { name: "login" }
  | { name: "dashboard" }
  | { name: "item"; id: string }
  /** `/invite#<code>`: the code rides in the fragment (PLAN-AUTH §2.4). */
  | { name: "invite" }
  /** `/device?code=…`: approve a CLI login (PLAN-AUTH §2.6). */
  | { name: "device" }
  | { name: "settings"; section: string | null }
  /** `/open/<id>?path=…`: relaunch an app whose private link stopped working (Relaunch.tsx). */
  | { name: "open"; id: string }
  | { name: "missing" };

/** Pages anyone may see, signed in or not. */
export const PUBLIC_PAGES: ReadonlySet<Match["name"]> = new Set(["login", "invite"]);

export function matchPath(path: string): Match {
  if (path === "/" || path === "") return { name: "dashboard" };
  if (path === "/login" || path === "/login/") return { name: "login" };
  if (path === "/invite" || path === "/invite/") return { name: "invite" };
  if (path === "/device" || path === "/device/") return { name: "device" };
  const s = /^\/settings(?:\/([a-z-]+))?\/?$/.exec(path);
  if (s) return { name: "settings", section: s[1] ?? null };
  const open = relaunchItem(path);
  if (open) return { name: "open", id: open };
  const m = /^\/items\/([^/]+)\/?$/.exec(path);
  if (m?.[1]) return { name: "item", id: decodeURIComponent(m[1]) };
  return { name: "missing" };
}

/** Click handler for in-app links: keeps modifier-clicks (new tab) native. */
export function linkClick(e: MouseEvent, path: string): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(path);
}
