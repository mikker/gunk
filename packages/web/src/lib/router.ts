// A tiny history router for /_/*. The server falls back to /_/ for any app path.

import { useEffect, useState } from "preact/hooks";

export const BASE = "/_";

type Listener = () => void;
const listeners = new Set<Listener>();

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  const url = path.startsWith(BASE) ? path : BASE + path;
  if (opts.replace) history.replaceState(null, "", url);
  else history.pushState(null, "", url);
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    for (const l of listeners) l();
  });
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

export type Match = { name: "login" } | { name: "dashboard" } | { name: "item"; id: string } | { name: "missing" };

export function matchPath(path: string): Match {
  if (path === "/" || path === "") return { name: "dashboard" };
  if (path === "/login" || path === "/login/") return { name: "login" };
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
