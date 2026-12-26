// The agent drawer on the item page (PLAN-AGENT §3), in its own chunk: this
// item's conversation, live; a prompt box (Enter sends, Shift+Enter a new
// line); Stop while a run goes; each edit with a small diff and Undo.

import type { AgentUndo } from "@gunk/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { linkClick } from "../lib/router";
import { Icon, type IconName } from "../ui/icons";
import { Button, toastError } from "../ui/kit";
import { type AgentProblem, clearProblem, conversation, loadEarlier, reconnect, sendPrompt, stopRun, subscribeConversation, watchConversation } from "./live";
import { type Diff, type Row, rows, undoOf } from "./rows";
import { markUndone, undoEdit, wasUndone } from "./undo";
import "./agent.css";

export type AgentDrawerProps = {
  /** The item's verified ID. */
  item: string;
  /** The item is an app (it has an index.html). */
  app: boolean;
  onHistory: () => void;
  /** The agent (or an Undo of its) changed the item's files: the page reads them again, and the app reloads. */
  onFilesChanged: () => void;
};

export function AgentDrawer({ item, app, onHistory, onFilesChanged }: AgentDrawerProps) {
  const store = useConversation(item);
  const { state, pending, problem } = store;
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => field.current?.focus(), [item]);

  const list = rows(state, pending);
  const busy = state.live.busy || pending.length > 0;
  useFileChanges(state.loaded, list, onFilesChanged);
  // Follows the conversation while scrolled to its end.
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    stick.current = true;
    if (!(await sendPrompt(item, text))) setDraft((d) => d || text);
  };

  return (
    <div class="agent">
      <div class="agent-log" ref={log} aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}>
        {state.earlier !== null && (
          <button type="button" class="bare agent-earlier" onClick={() => loadEarlier(item).catch(toastError)}>Load earlier</button>
        )}
        {!state.loaded && <p class="muted">Loading…</p>}
        {state.loaded && list.length === 0 && !problem && (
          <p class="agent-empty muted">{app
            ? "Ask for a change to this app. The agent edits its files, the app reloads, and you can undo each edit."
            : "Ask for a change to this document. The agent reads it, edits the text or data, and you can undo each edit."}</p>
        )}
        {list.map((r) => <RowView key={r.key} row={r} item={item} onHistory={onHistory} onFilesChanged={onFilesChanged} />)}
        {busy && !state.text && (
          <p class="agent-working" role="status"><span class="agent-pulse" aria-hidden="true" />{state.live.retry ? "Retrying…" : "Working…"}</p>
        )}
        {problem && <ProblemView problem={problem} onDismiss={() => clearProblem(item)} />}
      </div>
      <form class="agent-compose" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <textarea ref={field} rows={1} value={draft} placeholder={busy ? "Ask a follow-up…" : "Ask the agent…"} aria-label="Ask the agent"
          maxLength={32_000}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void submit();
            }
          }} />
        <div class="agent-compose-actions">
          {state.live.busy && <Button icon="stop" class="agent-stop" onClick={() => void stopRun(item)}>Stop</Button>}
          <Button type="submit" variant="primary" icon="send" aria-label="Send" title="Send (Enter)" disabled={!draft.trim()} />
        </div>
      </form>
    </div>
  );
}

function useConversation(item: string) {
  const [, tick] = useState(0);
  useEffect(() => {
    const unsub = subscribeConversation(item, () => tick((n) => n + 1));
    const stop = watchConversation(item);
    return () => {
      unsub();
      stop();
    };
  }, [item]);
  return conversation(item);
}

/** Calls `changed` when a file edit shows up after the conversation first loaded (not for those already in it). */
function useFileChanges(loaded: boolean, list: Row[], changed: () => void): void {
  const seen = useRef<Set<string> | null>(null);
  const keys = list.flatMap((r) => (r.kind === "tool" && r.file ? [r.key] : []));
  useEffect(() => {
    if (!loaded) return;
    if (!seen.current) {
      seen.current = new Set(keys);
      return;
    }
    const fresh = keys.filter((k) => !seen.current!.has(k));
    if (fresh.length === 0) return;
    for (const k of fresh) seen.current.add(k);
    changed();
  }, [loaded, keys.join(" ")]);
}

const TOOL_ICONS: Record<string, IconName> = {
  read_item: "eye",
  read_file: "eye",
  ui_guide: "eye",
  list_files: "files",
  update_data: "sliders",
  delete_file: "trash",
};

function RowView({ row, item, onHistory, onFilesChanged }: { row: Row; item: string; onHistory: () => void; onFilesChanged: () => void }) {
  switch (row.kind) {
    case "user":
      return <div class={`agent-user${row.queued || row.pending ? " is-waiting" : ""}`}>{row.text}{row.queued && <small>Queued</small>}</div>;
    case "assistant":
      return <div class={`agent-text${row.streaming ? " is-streaming" : ""}`}>{row.text}</div>;
    case "error":
      return <div class="agent-error" role="alert">{row.text}{(row.reason === "agent_no_key" || row.reason === "agent_budget") && <> <SettingsLink /></>}</div>;
    case "tool":
      return (
        <div class={`agent-tool is-${row.status}`}>
          <div class="agent-tool-head">
            <Icon name={TOOL_ICONS[row.name] ?? "pencil"} size={14} />
            <span>{row.label}</span>
            {row.file && !row.file.deleted && (
              <span class="agent-lines" aria-label={`${row.file.added} lines added, ${row.file.removed} removed`}>
                <ins>+{row.file.added}</ins> <del>−{row.file.removed}</del>
              </span>
            )}
            {row.status === "running" && <span class="agent-pulse" aria-hidden="true" />}
            <UndoButton item={item} call={row.key} undo={undoOf(row)} onHistory={onHistory} onDone={row.file ? onFilesChanged : undefined} />
          </div>
          {row.error && <p class="agent-tool-error">{row.error}</p>}
          {row.diff && row.status !== "error" && <DiffView diff={row.diff} />}
          {row.op && <p class="agent-op">{row.op}</p>}
        </div>
      );
  }
}

function DiffView({ diff }: { diff: Diff }) {
  return (
    <p class="agent-diff">
      {diff.before && <span>{diff.before}</span>}
      {diff.removed && <del>{diff.removed}</del>}
      {diff.added && <ins>{diff.added}</ins>}
      {diff.after && <span>{diff.after}</span>}
    </p>
  );
}

type UndoState = "idle" | "working" | "done" | "changed";

function UndoButton({ item, call, undo, onHistory, onDone }: { item: string; call: string; undo: AgentUndo | null; onHistory: () => void; onDone?: (() => void) | undefined }) {
  const [s, setS] = useState<UndoState>(() => (wasUndone(item, call) ? "done" : "idle"));
  if (!undo) return null;
  if (s === "done") return <span class="agent-undone">Undone</span>;
  if (s === "changed") {
    return (
      <span class="agent-undone" title="This part changed since the edit, so Undo would overwrite newer work.">
        Changed since · <button type="button" class="bare agent-link" onClick={onHistory}>History</button>
      </span>
    );
  }
  return (
    <Button variant="ghost" icon="undo" class="agent-undo" disabled={s === "working"}
      onClick={async () => {
        setS("working");
        try {
          const r = await undoEdit(item, undo);
          if (r === "done") {
            markUndone(item, call);
            onDone?.();
          }
          setS(r);
        } catch (e) {
          setS("idle");
          toastError(e);
        }
      }}>
      Undo
    </Button>
  );
}

function SettingsLink() {
  return <a href="/_/settings/agent" onClick={(e) => linkClick(e, "/settings/agent")}>Set a key in Settings → Agent</a>;
}

function ProblemView({ problem, onDismiss }: { problem: AgentProblem; onDismiss: () => void }) {
  // Not an error: another tab has the live view. Quiet, and back on a click (or when this tab gets focus).
  if (problem.kind === "replaced") {
    return (
      <p class="agent-paused muted" role="status">
        Open in another tab: <button type="button" class="bare agent-link" onClick={reconnect}>reconnect</button>
      </p>
    );
  }
  const text =
    problem.kind === "no_key" ? "The agent needs a model key." :
    problem.kind === "budget" ? `This month's budget on your organization's key is spent${problem.spentUsd !== null && problem.limitUsd !== null ? ` ($${problem.spentUsd.toFixed(2)} of $${problem.limitUsd.toFixed(2)})` : ""}. Add a key of your own to go on.` :
    problem.kind === "rate_limited" ? "That's a lot of prompts at once. Wait a minute and send it again." :
    problem.kind === "signed_out" ? "You're signed out. Sign in again to use the agent." :
    problem.kind === "gone" ? "You can't use the agent on this item any more." :
    problem.message;
  return (
    <div class="agent-error" role="alert">
      <span>{text}{(problem.kind === "no_key" || problem.kind === "budget") && <> <SettingsLink /></>}</span>
      <Button variant="ghost" icon="close" aria-label="Dismiss" onClick={onDismiss} />
    </div>
  );
}
