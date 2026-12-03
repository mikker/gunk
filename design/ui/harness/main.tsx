// The harness entry: the real pages, a look and a colour scheme from the URL.
//
//   /?look=<id>&page=<page>&scheme=<light|dark>
//
// page: login, dashboard, item, item-share, item-files, item-history,
// item-data, item-details, site, site-files, dialog, missing. Each renders fully on load; when it
// has, <html data-ready> is set. Clicking around works too (links route in-app).

import { render } from "preact";
import { useEffect } from "preact/hooks";
import "../../../packages/web/src/styles.css";
import { matchPath, useLocation } from "../../../packages/web/src/lib/router";
import { ItemPage } from "../../../packages/web/src/pages/ItemPage";
import { Dashboard } from "../../../packages/web/src/pages/Dashboard";
import { Login } from "../../../packages/web/src/pages/Login";
import { Missing } from "../../../packages/web/src/pages/Missing";
import { ConfirmHost, confirmDialog, ToastHost } from "../../../packages/web/src/ui/kit";
import "./harness.css";
import "../looks/fonts.css";
import "../looks/ink.css";
import { NOTE_ID, SITE_ID } from "./fixtures";

export const LOOKS = ["ink-system", "ink-paramount", "ink-plex", "ink-mono", "ink-duo", "ink-quattro", "ink-geist"] as const;

const root = document.documentElement;
const first = new URLSearchParams(location.search);
root.dataset.look = first.get("look") ?? "ink-system";
const scheme = first.get("scheme");
if (scheme === "light" || scheme === "dark") root.dataset.scheme = scheme;
// The plain-HTTP notice is real on this dev server but not in production: hidden unless ?http.
if (!first.has("http")) root.dataset.hideHttp = "";

/** Waits for an element, then acts on it. */
function when(selector: string, act: (el: HTMLElement) => void, timeout = 5000): Promise<void> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const poll = () => {
      const el = document.querySelector<HTMLElement>(selector);
      if (el) {
        act(el);
        resolve();
      } else if (Date.now() - t0 > timeout) resolve();
      else setTimeout(poll, 20);
    };
    poll();
  });
}

const settle = () => new Promise((r) => setTimeout(r, 120));

/** What each page does after mounting, before it's ready to capture. */
const SETUP: Record<string, () => Promise<unknown>> = {
  item: () => when(".cm-content", () => {}),
  site: () => when(".cm-content", () => {}),
  "site-files": () => when('.bar-actions button[aria-label^="Files"]', (b) => b.click()),
  "item-share": () => when(".bar-actions button[aria-expanded]", (b) => b.click()),
  "item-files": async () => {
    await when('.bar-actions button[aria-label^="Files"]', (b) => b.click());
    await when(".file-name", (b) => b.click());
  },
  "item-history": () => when('.bar-actions button[aria-label="History"]', (b) => b.click()),
  "item-details": () => when('.bar-actions button[aria-label="Expiry and tags"]', (b) => b.click()),
  "item-data": () => when('.tabs button:nth-child(2)', (b) => b.click()),
  dialog: async () => {
    await when(".item-row", () => {});
    void confirmDialog({
      title: 'Delete "Gift ideas"?',
      body: "This deletes its body, data and files for good. Its links stop working.",
      confirm: "Delete",
      danger: true,
    });
  },
};

function Harness() {
  const { path, search } = useLocation();
  const route = matchPath(path);
  const page = search.get("page") ?? "dashboard";

  useEffect(() => {
    if (path !== "/") return;
    const setup = SETUP[page] ?? (() => Promise.resolve());
    void Promise.all([setup(), document.fonts.ready])
      .then(settle)
      .then(() => {
        root.dataset.ready = "";
      });
  }, []);

  if (route.name === "item") return <ItemPage key={route.id} id={route.id} />;
  if (route.name === "login") return <Login onLogin={() => {}} />;
  if (route.name !== "dashboard") return <Missing />;
  if (page === "login") return <Login onLogin={() => {}} host="gunk.work" />;
  if (page === "missing") return <Missing what="item" />;
  if (page.startsWith("site")) return <ItemPage id={SITE_ID} />;
  if (page.startsWith("item")) return <ItemPage id={NOTE_ID} />;
  return <Dashboard onLogout={() => {}} />;
}

render(
  <>
    <Harness />
    <ConfirmHost />
    <ToastHost />
  </>,
  document.getElementById("app")!,
);
