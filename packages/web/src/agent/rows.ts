// The agent drawer's rows (AgentDrawer.tsx): a conversation (conversation.ts)
// as prompts, answers and tool calls in words, each edit with a small diff and
// its Undo. Pure; in the drawer's chunk.

import type { AgentEditDetails, AgentEntry, AgentFileChange, AgentUndo, Json } from "@gunk/shared";
import { type Block, blocks, type Conversation, type Pending, textOf } from "./conversation";

export type ToolStatus = "running" | "done" | "error";

export type Row =
  | { kind: "user"; key: string; text: string; queued?: boolean; pending?: boolean }
  | { kind: "assistant"; key: string; text: string; streaming?: boolean }
  | { kind: "tool"; key: string; name: string; status: ToolStatus; label: string; args: Record<string, Json>; error?: string; diff?: Diff; op?: string; file?: AgentFileChange; details?: AgentEditDetails }
  | { kind: "error"; key: string; text: string; reason?: string };

/** The drawer's rows: the conversation, the run going on, and prompts not yet in it. */
export function rows(c: Conversation, pending: readonly Pending[] = []): Row[] {
  const results = new Map<string, AgentEntry>();
  for (const e of c.entries) if (e.role === "toolResult" && e.toolCallId) results.set(e.toolCallId, e);
  const running = new Map(c.live.tools.map((t) => [t.callId, t]));
  const out: Row[] = [];
  for (const e of c.entries) {
    if (e.role === "user") out.push({ kind: "user", key: `e${e.id}`, text: textOf(e.content) });
    if (e.role !== "assistant") continue;
    blocks(e).forEach((b, i) => {
      if (b.type === "text" && b.text?.trim()) out.push({ kind: "assistant", key: `e${e.id}.${i}`, text: b.text });
      if (b.type === "toolCall" && b.id && b.name) {
        const result = results.get(b.id);
        const slot = running.get(b.id);
        const status: ToolStatus = result ? (result.isError ? "error" : "done") : slot && slot.status !== "done" ? "running" : "done";
        out.push(toolRow(`t${b.id}`, b.name, b.arguments ?? {}, status, result));
      }
    });
    if (e.error) out.push({ kind: "error", key: `x${e.id}`, text: e.error });
  }
  if (c.text?.trim()) out.push({ kind: "assistant", key: "streaming", text: c.text, streaming: true });
  for (const q of c.live.queued) out.push({ kind: "user", key: `q${q.id}`, text: q.text, queued: true });
  for (const p of pending) out.push({ kind: "user", key: p.key, text: p.text, pending: true });
  const f = c.live.runFailure;
  if (f && !c.live.busy && f.reason !== "aborted") out.push({ kind: "error", key: "failure", text: failureText(f.reason, f.detail), reason: f.reason });
  if (f?.reason === "aborted" && !c.live.busy) out.push({ kind: "error", key: "failure", text: "Stopped.", reason: "aborted" });
  return out;
}

function toolRow(key: string, name: string, args: Record<string, Json>, status: ToolStatus, result: AgentEntry | undefined): Extract<Row, { kind: "tool" }> {
  const row: Extract<Row, { kind: "tool" }> = { kind: "tool", key, name, status, args, label: toolLabel(name, status, args) };
  if (status === "error" && result) row.error = errorText(result);
  if (name === "edit_body" && typeof args.oldText === "string" && typeof args.newText === "string") row.diff = smallDiff(args.oldText, args.newText);
  if (name === "update_data" && typeof args.op === "string") row.op = opText(args);
  if (status === "done" && result?.details && typeof result.details === "object") row.details = result.details as AgentEditDetails;
  const file = row.details?.file;
  if (file) {
    row.file = file;
    if (file.created) row.label = `Created ${file.path}`;
  }
  return row;
}

export function toolLabel(name: string, status: ToolStatus, args: Record<string, Json> = {}): string {
  const going = status === "running";
  switch (name) {
    case "read_item":
      return going ? "Reading the document…" : status === "error" ? "Couldn't read the document" : "Read the document";
    case "edit_body":
      return going ? "Editing the body…" : status === "error" ? "Couldn't edit the body" : "Edited the body";
    case "update_data":
      return going ? "Updating data…" : status === "error" ? "Couldn't update data" : "Updated data";
    case "list_files":
      return going ? "Listing files…" : status === "error" ? "Couldn't list files" : "Listed files";
    case "ui_guide":
      return going ? "Reading the UI guide…" : status === "error" ? "Couldn't read the UI guide" : "Read the UI guide";
    case "read_file":
    case "write_file":
    case "edit_file":
    case "delete_file": {
      const [doing, done, fail] = FILE_VERBS[name]!;
      const path = typeof args.path === "string" ? args.path : "a file";
      return going ? `${doing} ${path}…` : status === "error" ? `Couldn't ${fail} ${path}` : `${done} ${path}`;
    }
    default:
      return `${going ? "Running" : "Ran"} ${name}${Object.keys(args).length ? "…" : ""}`;
  }
}

const FILE_VERBS: Record<string, [string, string, string]> = {
  read_file: ["Reading", "Read", "read"],
  write_file: ["Writing", "Wrote", "write"],
  edit_file: ["Editing", "Edited", "edit"],
  delete_file: ["Deleting", "Deleted", "delete"],
};

/** A failed tool result's message: the Gunk error in its output, else its text. */
function errorText(e: AgentEntry): string {
  const text = textOf(e.content);
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // not JSON
  }
  return text.slice(0, 200);
}

const OPS: Record<string, string> = { set: "Set", merge: "Merged into", push: "Added to", del: "Removed" };

/** "Set /title to "Shop"", one line. */
export function opText(args: Record<string, Json>): string {
  const op = String(args.op);
  const path = typeof args.path === "string" && args.path !== "" ? args.path : "the root";
  if (op === "del" || args.value === undefined) return `${OPS[op] ?? op} ${path}`;
  const v = JSON.stringify(args.value);
  const short = v.length > 60 ? `${v.slice(0, 57)}…` : v;
  return op === "set" ? `Set ${path} to ${short}` : `${OPS[op] ?? op} ${path}: ${short}`;
}

export function failureText(reason: string, detail?: string): string {
  switch (reason) {
    case "agent_no_key":
      return "No model key is set for you or your organization.";
    case "agent_budget":
      return "This month's budget on your organization's key ran out.";
    case "turn_limit":
      return "Stopped after too many steps. Ask again to go on.";
    case "interrupted":
    case "orphaned":
    case "faulted":
    case "restart_limit":
      return "The run was cut off. Ask again to go on.";
    case "model_error":
      return detail ? `The model failed: ${detail}` : "The model failed.";
    default:
      return detail ? `${reason}: ${detail}` : `The run ended: ${reason}.`;
  }
}

// ---------------------------------------------------------------------------
// The small diff an edit shows

/** What changed between two texts: the common start and end (trimmed to a little context), and the middle of each. */
export type Diff = { before: string; removed: string; added: string; after: string };

const CONTEXT = 40;

export function smallDiff(oldText: string, newText: string): Diff {
  let start = 0;
  const max = Math.min(oldText.length, newText.length);
  while (start < max && oldText[start] === newText[start]) start++;
  let end = 0;
  while (end < max - start && oldText[oldText.length - 1 - end] === newText[newText.length - 1 - end]) end++;
  // Whole words ("Friday" → "Saturday", not "Fri" → "Satur"), which never splits a surrogate pair either.
  const word = (c: string | undefined) => c !== undefined && !/\s/.test(c);
  while (start > 0 && (word(oldText[start - 1]) && (word(oldText[start]) || word(newText[start])))) start--;
  while (end > 0 && word(oldText[oldText.length - end]) && (word(oldText[oldText.length - end - 1]) || word(newText[newText.length - end - 1]))) end--;
  const before = oldText.slice(0, start);
  const after = oldText.slice(oldText.length - end);
  return {
    before: before.length > CONTEXT ? `…${before.slice(-CONTEXT)}` : before,
    removed: oldText.slice(start, oldText.length - end),
    added: newText.slice(start, newText.length - end),
    after: after.length > CONTEXT ? `${after.slice(0, CONTEXT)}…` : after,
  };
}

/** Whether an edit row can offer Undo. */
export function undoOf(row: Row): AgentUndo | null {
  return row.kind === "tool" && row.status === "done" ? (row.details?.undo ?? null) : null;
}

