import { DocumentIconView } from "./DocumentIcon";
import { Dialog } from "@base-ui/react/dialog";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { SearchEnabled, useDocumentSearch } from "../lib/documentSearch";
import { useJumpOpen } from "../lib/jumpOpen";
import { navigate } from "../lib/router";
import { Button } from "./kit";
import { Icon } from "./icons";
import "./jump.css";

export function Jump({ current }: { current?: string }) {
  return useContext(SearchEnabled) ? <Switcher current={current} /> : null;
}

function Switcher({ current }: { current?: string }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.isComposing || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) setOpen(o => !o);
    };
    const close = () => setOpen(false);
    addEventListener("keydown", key, true);
    addEventListener("blur", close);
    return () => {
      removeEventListener("keydown", key, true);
      removeEventListener("blur", close);
    };
  }, []);
  useEffect(() => { if (!open) setQ(""); }, [open]);
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger className="btn btn-ghost jump-trigger" aria-label="Jump to document" aria-keyshortcuts="Meta+k Control+k" title="Jump to document (⌘/Ctrl K)">
      <Icon name="search" /><span>Jump</span>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="dialog-backdrop" />
      <Dialog.Popup className="dialog jump" aria-label="Jump to document" initialFocus={input}>
        {open && <Results current={current} input={input} q={q} setQ={setQ} close={() => setOpen(false)} />}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

function Results({current, input, q, setQ, close}: {
  current?: string; input: {current: HTMLInputElement | null}; q: string; setQ: (q: string) => void; close: () => void;
}) {
  const { hits, loading, failed } = useDocumentSearch(q, current);
  const [selected, select] = useState("");
  const index = Math.max(0, hits.findIndex(r => r.id === selected));
  const active = hits[index];
  const handoff = useJumpOpen(current ? active?.id : undefined, !!q || !!selected);
  useLayoutEffect(() => {
    document.getElementById(`jump-${index}`)?.scrollIntoView({block:"nearest"});
  }, [index, active?.id]);
  const pick = (id: string) => {
    handoff(id);
    close();
    navigate(`/items/${encodeURIComponent(id)}`);
  };
  return <>
    <div class="jump-field">
      <Icon name="search" />
      <input ref={input} role="combobox" aria-label="Jump to document" placeholder="Jump to…" autoComplete="off"
        aria-expanded="true" aria-controls="jump-list" aria-autocomplete="list" enterKeyHint="go"
        aria-activedescendant={active ? `jump-${index}` : undefined} value={q}
        onInput={e => { setQ(e.currentTarget.value); select(""); }}
        onKeyDown={e => {
          if (!active || e.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); pick(active.id); }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            select(hits[(index + hits.length + (e.key === "ArrowDown" ? 1 : -1)) % hits.length]!.id);
          }
        }} />
      <Button variant="ghost" icon="close" aria-label="Close" onClick={close} />
    </div>
    <div id="jump-list" role="listbox" aria-label="Documents" aria-busy={loading}>
      {hits.map((r,i) => <div key={r.id} id={`jump-${i}`} role="option" aria-selected={index === i}
        onMouseDown={e => e.preventDefault()} onClick={() => pick(r.id)}>
        <DocumentIconView icon={r.icon} hasIndexHtml={r.hasIndexHtml} /><span>{r.title || "Untitled"}</span>
        {r.slug && <small>{r.slug}</small>}
      </div>)}
    </div>
    {!active && <div class="muted" role="status">{failed ? "Search failed" : loading ? "Searching…" : "No documents found"}</div>}
  </>;
}
