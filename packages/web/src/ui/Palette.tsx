// ⌘K: find a document or run an action, in one list. Empty, it offers what applies
// here (this document's actions first, then making things), then recent documents;
// typing ranks both together (actions/rank.ts); `>` lists actions only.

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type Action, type ActionContext, currentContext, iconOf, runAction, subscribeContext, titleOf } from "../actions";
import { ariaKeys, formatKeys, isMac } from "../actions/keys";
import { setPaletteOpen, usePaletteOpen } from "../actions/palette";
import { parseQuery } from "../actions/rank";
import { paletteRows, type Row } from "../actions/rows";
import { useDocumentSearch } from "../lib/documentSearch";
import { useJumpOpen } from "../lib/jumpOpen";
import { navigate } from "../lib/router";
import { DocumentIconView } from "./DocumentIcon";
import { Icon } from "./icons";
import { Button } from "./kit";
import "./palette.css";

const LABEL = "Find or run a command";
const PALETTE_KEYS = "mod+k";

/** The header's button for ⌘K. */
export function PaletteTrigger() {
  const open = usePaletteOpen();
  return (
    <button type="button" class="btn btn-ghost palette-trigger" aria-label={LABEL} aria-haspopup="dialog" aria-expanded={open}
      aria-keyshortcuts={ariaKeys(PALETTE_KEYS)} title={`${LABEL} (${formatKeys(PALETTE_KEYS, isMac)})`}
      onClick={() => runAction("app.palette")}>
      <Icon name="search" /><span>Find</span>
    </button>
  );
}

/** The dialog, once for the app. `docs`: false while search is off (an expired session): actions only. */
export function Palette({ docs }: { docs: boolean }) {
  const open = usePaletteOpen();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  // An action runs once the dialog has closed and given focus back, so what it opens or focuses keeps it.
  const pending = useRef<{ action: Action; extra?: Partial<ActionContext> } | null>(null);
  useEffect(() => {
    const close = () => setPaletteOpen(false);
    addEventListener("blur", close);
    return () => {
      removeEventListener("blur", close);
      setPaletteOpen(false);
    };
  }, []);
  useEffect(() => { if (!open) setQ(""); }, [open]);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => setPaletteOpen(o)} onOpenChangeComplete={(o) => {
      const a = pending.current;
      pending.current = null;
      if (!o && a) runAction(a.action.id, a.extra);
    }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop" />
        <Dialog.Popup className="dialog palette" aria-label={LABEL} initialFocus={input}>
          {open && <Results docs={docs} input={input} q={q} setQ={setQ} close={() => setPaletteOpen(false)}
            run={(action, extra) => { pending.current = { action, ...(extra ? { extra } : {}) }; setPaletteOpen(false); }} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function useLiveContext(): ActionContext {
  const [, tick] = useState(0);
  useEffect(() => subscribeContext(() => tick((n) => n + 1)), []);
  return currentContext();
}

function Results({ docs, input, q, setQ, close, run }: {
  docs: boolean;
  input: { current: HTMLInputElement | null };
  q: string;
  setQ: (q: string) => void;
  close: () => void;
  run: (a: Action, extra?: Partial<ActionContext>) => void;
}) {
  const ctx = useLiveContext();
  const current = ctx.route.name === "item" ? ctx.route.id : undefined;
  const { q: query, actionsOnly } = parseQuery(q);
  const { hits, loading, failed } = useDocumentSearch(actionsOnly ? "" : query, current, 20, false, !docs || actionsOnly);
  const rows = paletteRows(q, ctx, hits);
  const [selected, select] = useState("");
  const index = Math.max(0, rows.findIndex((r) => r.key === selected));
  const active = rows[index];
  const activeDoc = active?.kind === "doc" ? active.hit.id : undefined;
  const handoff = useJumpOpen(current ? activeDoc : undefined, !!q || !!selected);
  useLayoutEffect(() => {
    document.getElementById(`palette-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index, active?.key]);
  const pick = (row: Row) => {
    if (row.kind === "action") return run(row.action);
    if (row.kind === "ask") return run(row.action, { ask: row.query });
    handoff(row.hit.id);
    close();
    navigate(`/items/${encodeURIComponent(row.hit.id)}`);
  };
  return <>
    <div class="palette-field">
      <Icon name="search" />
      <input ref={input} role="combobox" aria-label={LABEL} placeholder="Find or run a command…" autoComplete="off"
        aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" enterKeyHint="go"
        aria-activedescendant={active ? `palette-${index}` : undefined} value={q}
        onInput={(e) => { setQ(e.currentTarget.value); select(""); }}
        onKeyDown={(e) => {
          if (!active || e.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); pick(active); }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            select(rows[(index + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]!.key);
          }
        }} />
      <Button variant="ghost" icon="close" aria-label="Close" onClick={close} />
    </div>
    <div id="palette-list" role="listbox" aria-label="Results" aria-busy={loading}>
      {rows.map((r, i) => (
        <div key={r.key} id={`palette-${i}`} role="option" aria-selected={index === i} class={r.kind === "doc" ? undefined : `palette-action${r.kind === "ask" ? " palette-ask" : ""}`}
          onMouseDown={(e) => e.preventDefault()} onClick={() => pick(r)}>
          {r.kind === "ask" ? <>
            <Icon name="sparkle" /><span><b>Ask:</b> {r.query}</span>
          </> : r.kind === "action" ? <>
            <Icon name={iconOf(r.action, ctx)} /><span>{titleOf(r.action, ctx)}</span>
            {r.action.keys && <kbd>{formatKeys(r.action.keys, isMac)}</kbd>}
          </> : <>
            <DocumentIconView icon={r.hit.icon} hasIndexHtml={r.hit.hasIndexHtml} /><span>{r.hit.title || "Untitled"}</span>
            {r.hit.slug && <small>{r.hit.slug}</small>}
          </>}
        </div>
      ))}
    </div>
    {!active && <div class="muted" role="status">{failed ? "Search failed" : loading ? "Searching…" : "No matches"}</div>}
  </>;
}
