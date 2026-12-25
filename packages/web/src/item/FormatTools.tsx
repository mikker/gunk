import { Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Icon } from "../ui/icons";
import { commands, format, isReference, referenceModes, slashAt, type Command } from "./formatting";
import { Popover } from "@base-ui/react/popover";
import { openReferencePicker } from "./referencePicker";

type Menu = { rows: Command[]; index: number; range?: { from: number; to: number } };
type Button = Command | "headings";
export type Tools = { view: EditorView; menu?: Menu; run: (command: Button) => void; close: () => void };

export function formatting(show: (tools: Tools | null) => void, writable: () => boolean, links: () => boolean, boundary: () => void) {
  let current: Tools | null = null;
  function update(view: EditorView, menu?: Menu) {
    if (!view.hasFocus || !writable()) {
      if (current) show(current = null);
      return;
    }
    if (!menu && current && !current.menu) return;
    const tools: Tools = { view, menu, close: () => update(view), run(command) {
      if (current !== tools || !view.hasFocus || !writable() || view.compositionStarted) return;
      if (command === "headings") return update(view, { rows: ["h1", "h2", "h3"], index: 0 });
      update(view);
      boundary();
      if (isReference(command)) openReferencePicker(view, menu?.range, referenceModes[command]);
      else view.dispatch({ ...format(view.state, command, menu?.range), userEvent: "input.format", scrollIntoView: true });
      boundary();
    } };
    show(current = tools);
  }
  function accept() {
    const menu = current?.menu;
    if (!menu) return false;
    current!.run(menu.rows[menu.index]!);
    return true;
  }
  return { accept, reset() { show(current = null); }, extension: [
    EditorView.updateListener.of(u => {
      if (!u.focusChanged && !u.docChanged && !u.selectionSet && !u.transactions.some(t => t.reconfigured)) return;
      const typed = u.docChanged && !u.view.compositionStarted && u.transactions.some(t => t.isUserEvent("input.type") || t.isUserEvent("delete"));
      const match = typed && writable() && slashAt(u.state, links());
      update(u.view, match ? { rows: match.rows, range: { from: match.from, to: match.to }, index: 0 } : undefined);
    }),
    Prec.highest(EditorView.domEventHandlers({
      compositionstart(_, view) { update(view); },
      keydown(e, view) {
        const menu = current?.menu;
        if (!menu || view.compositionStarted || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
        const { rows, index } = menu;
        if (e.key === "Escape") update(view);
        else if (e.key === "Enter" || e.key === "Tab") return accept();
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          update(view, { ...menu, index: (index + rows.length + (e.key === "ArrowUp" ? -1 : 1)) % rows.length });
        } else return false;
        return true;
      },
    })),
  ] };
}

function Glyph({ command }: { command: Command }) {
  switch (command) {
    case "app": return <Icon name="app" />;
    case "preview": return <Icon name="eye" />;
    case "embed": return <Icon name="doc" />;
    case "link": return <Icon name="link" />;
    case "bold": return <b>B</b>;
    case "italic": return <i>I</i>;
    case "bullet": case "number": case "task": case "code":
      return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d={{
          bullet: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
          number: "M10 7h11M10 17h11M2 5l2-1v6M2 15c0-3 5-2 3 1l-3 4h4",
          task: "M19 12v8H4V5h10M9 11l3 3L21 4",
          code: "M7 6l-5 6 5 6M17 6l5 6-5 6M14 4l-4 16",
        }[command]} />
      </svg>;
    default: return <b>{command.toUpperCase()}</b>;
  }
}

const buttons: Button[] = ["bold", "italic", "headings", "bullet", "number", "task", "code", "link"];
export function FormatTools({ tools: { view, menu, run, close }, links, picking }: { tools: Tools; links: boolean; picking: boolean }) {
  const active = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => active.current?.scrollIntoView({ block: "nearest" }), [menu]);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    // closest() cannot cross the editor’s shadow boundary.
    const scroll = (view.root as ShadowRoot).host.closest<HTMLElement>(".doc-scroll");
    if (!viewport || !scroll) return;
    let frame = 0;
    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // The keyboard can obscure the document, or just the app below it.
        const doc = scroll.getBoundingClientRect();
        const bottom = Math.min(doc.bottom, viewport.offsetTop + viewport.height);
        const inset = doc.bottom - bottom;
        // Use page coordinates outside the scrolling query container. On iOS
        // innerHeight need not match the containing block of a fixed bar.
        const toolbar = bar.current;
        if (toolbar) {
          toolbar.toggleAttribute("data-raised", inset > 0);
          toolbar.style.left = `${window.scrollX + doc.left}px`;
          toolbar.style.width = `${doc.width}px`;
        }
        const height = toolbar?.offsetHeight ?? 0;
        if (toolbar) toolbar.style.top = `${window.scrollY + bottom - height}px`;
        if (!height && !inset && !menu && !picking) {
          scroll.style.removeProperty("--keyboard-space");
          return;
        }
        scroll.style.setProperty("--keyboard-space", `${inset + height + 12}px`);
        const r = view.coordsAtPos(view.state.selection.main.head);
        if (!r) return;
        const top = Math.max(viewport.offsetTop, doc.top);
        if (r.bottom > bottom - height - 12) scroll.scrollTop += r.bottom - bottom + height + 12;
        else if (r.top < top) scroll.scrollTop += r.top - top - 8;
      });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(scroll);
    reveal();
    viewport.addEventListener("resize", reveal);
    viewport.addEventListener("scroll", reveal);
    window.addEventListener("scroll", reveal);
    view.contentDOM.addEventListener("input", reveal);
    view.contentDOM.addEventListener("keyup", reveal);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.removeEventListener("resize", reveal);
      viewport.removeEventListener("scroll", reveal);
      window.removeEventListener("scroll", reveal);
      view.contentDOM.removeEventListener("input", reveal);
      view.contentDOM.removeEventListener("keyup", reveal);
      scroll.style.removeProperty("--keyboard-space");
    };
  }, [view, !!menu, picking]);
  if (picking) return null;
  if (menu) return <CaretPopup view={view} close={close}>
    <div role="listbox" aria-label="Markdown commands">
      {menu.rows.map((command, i) => <div key={command} role="option" ref={i === menu.index ? active : undefined}
        aria-selected={i === menu.index} onClick={() => run(command)}>
        <div class="format-icon"><Glyph command={command} /></div>{commands[command]}
      </div>)}
    </div>
  </CaretPopup>;
  return createPortal(<div ref={bar} class="format-bar" role="toolbar" aria-label="Markdown" onMouseDown={e => e.preventDefault()}>
    {buttons.map(command => (links || command !== "link") && <button type="button" class="ghost" key={command} aria-label={command === "headings" ? "Headings" : commands[command]}
      onClick={() => run(command)}>{command === "headings" ? <b>H</b> : <Glyph command={command} />}</button>)}
  </div>, document.body);
}

function CaretPopup({ view, close, children }: {
  view: EditorView; close: () => void; children: preact.ComponentChildren;
}) {
  const anchor = {contextElement: view.contentDOM, getBoundingClientRect() {
    const r = view.coordsAtPos(view.state.selection.main.head);
    return r ? new DOMRect(r.left, r.top, 1, r.bottom - r.top) : view.dom.getBoundingClientRect();
  }};
  return <Popover.Root open onOpenChange={open => { if (!open) close(); }}>
    <Popover.Portal><Popover.Positioner className="floating" anchor={anchor} align="start" sideOffset={5} collisionPadding={8}>
      <Popover.Popup className="ref-panel" initialFocus={false} finalFocus={false} onMouseDown={e => e.preventDefault()}>
        {children}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
