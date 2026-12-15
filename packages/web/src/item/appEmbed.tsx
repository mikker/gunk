import { DocumentIconView } from "../ui/DocumentIcon";
import { WidgetType, type EditorView } from "@codemirror/view";
import type { ItemResponse, OpenResponse, ServerMessage } from "@gunk/shared";
import { render } from "preact";
import { api } from "../lib/api";
import { wsUrl } from "../lib/cap";
import { BASE, currentPath, linkClick, matchPath } from "../lib/router";
import { Icon } from "../ui/icons";
import { ArtifactFrame } from "./AppView";
import css from "./appEmbed.css?inline";

const sheet = new CSSStyleSheet();
sheet.replaceSync(css);
const cleanup = new WeakMap<HTMLElement, () => void>();
// One slot per editor, including pending opens. CodeMirror may replace an
// equivalent widget object while keeping its DOM and running app intact.
const active = new WeakMap<EditorView, () => void>();

export class AppEmbed extends WidgetType {
  constructor(readonly id: string, readonly label: string) { super(); }
  override eq(other: AppEmbed) { return other.id === this.id && other.label === this.label; }
  toDOM(view: EditorView) {
    if (!view.root.adoptedStyleSheets.includes(sheet)) view.root.adoptedStyleSheets.push(sheet);
    const host = document.createElement("span");
    host.className = "md-app";
    host.onmousedown = e => e.preventDefault();
    const path = `${BASE}/items/${this.id}`;
    const route = matchPath(currentPath());
    const self = route.name === "item" && route.id === this.id;
    const title = this.label || "App";
    const edit = () => {
      const anchor = view.posAtDOM(host) + 2;
      view.focus();
      view.dispatch({selection:{anchor}, scrollIntoView:true});
    };
    const paint = (state: "idle" | "loading" | "unavailable" | "running", root?: string, icon?: ItemResponse["item"]["icon"]) => {
      render(<>
        <span class="app-bar">
          <a href={state === "unavailable" ? undefined : path} onClick={e => state !== "unavailable" && linkClick(e, path)}>
            <DocumentIconView icon={icon} hasIndexHtml /><strong>{title}</strong>{state !== "unavailable" && "Open ↗"}
          </a>
          {!self && <button class="app-toggle" type="button" onClick={() => release ? stop() : run()}>{release ? "Stop" : "Run app"}</button>}
          {!view.state.readOnly && <button type="button" aria-label="Edit reference" onClick={edit}><Icon name="pencil" /></button>}
        </span>
        {root && <ArtifactFrame root={root} title={title} />}
        {state === "loading" && <span role="status">Loading…</span>}
        {state === "unavailable" && <span role="status">App unavailable</span>}
      </>, host);
    };
    let release: (() => void) | undefined;
    const stop = (failed = false) => {
      if (!release) return;
      release();
      release = undefined;
      active.delete(view);
      paint(failed ? "unavailable" : "idle");
    };
    const run = async () => {
      active.get(view)?.();
      active.set(view, stop);
      const controller = new AbortController();
      const {signal} = controller;
      let socket: WebSocket | undefined;
      const fail = () => { if (!signal.aborted) stop(true); };
      const timeout = setTimeout(fail, 15000);
      release = () => {
        controller.abort();
        clearTimeout(timeout);
        socket?.close();
      };
      paint("loading");
      try {
        const target = `/api/items/${this.id}`;
        const {item} = await api<ItemResponse>(`${target}?body=0&data=0`, {signal});
        if (!item.hasIndexHtml || signal.aborted) return fail();
        const cap = await api<OpenResponse>(`${target}/open`, {method:"POST", json:{role:"read"}, signal});
        if (cap.role !== "read" || signal.aborted) return fail();
        // Even apps without the SDK must stop on fencing. Subscribe to no
        // content and wait for the server to confirm this target grant.
        socket = new WebSocket(wsUrl(cap.url, "_ws?subscribe="));
        socket.onclose = fail;
        socket.onmessage = ({data}) => {
          if (signal.aborted) return;
          const msg: ServerMessage = JSON.parse(data);
          if (msg.type !== "hello" || msg.role !== "view") return fail();
          socket!.onmessage = null;
          clearTimeout(timeout);
          paint("running", cap.url, item.icon);
        };
      } catch { fail(); }
    };
    paint(self ? "unavailable" : "idle");
    const observer = new IntersectionObserver(entries => {
      if (!entries.at(-1)?.isIntersecting) stop();
    });
    observer.observe(host);
    cleanup.set(host, () => {
      observer.disconnect();
      stop();
      render(null, host);
    });
    return host;
  }
  override destroy(dom: HTMLElement) { cleanup.get(dom)?.(); }
}
