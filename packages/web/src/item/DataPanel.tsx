// The Data tab: the item's JSON `data`, live over `_ws`, as a tree with simple
// editing (set a value, add a key, delete a key).

import { formatPointer, type Json, type JsonObject } from "@toilet/shared";
import { useState } from "preact/hooks";
import type { JsonSocket, OpInput } from "../lib/jsonws";
import { Icon } from "../ui/icons";
import { Button, toastError } from "../ui/kit";
import { useSocket } from "./useSocket";

/** Parses what was typed: JSON when it parses, else the text as a string. */
export function parseLoose(s: string): Json {
  const t = s.trim();
  if (t === "") return "";
  try {
    return JSON.parse(t) as Json;
  } catch {
    return s;
  }
}

export function DataPanel({ sock }: { sock: JsonSocket | null }) {
  useSocket(sock);
  if (!sock) return null;
  const { data, dataRev, tooLarge } = sock.data;
  const run = (op: OpInput) => sock.op(op).catch(toastError);

  if (tooLarge) return <p class="muted pad">The data is too large to show live here. Fetch it over the API.</p>;
  const root: Json = data ?? {};
  return (
    <div class="data">
      <div class="data-head">
        <span class={`dot ${sock.status}`} title={sock.status} />
        <span class="muted">rev {dataRev}</span>
      </div>
      {isContainer(root) ? (
        <Children value={root} path={[]} run={run} />
      ) : (
        <Node name="(root)" value={root} path={[]} run={run} />
      )}
    </div>
  );
}

type Run = (op: OpInput) => Promise<unknown>;

function isContainer(v: Json): v is JsonObject | Json[] {
  return typeof v === "object" && v !== null;
}

function Children({ value, path, run }: { value: JsonObject | Json[]; path: string[]; run: Run }) {
  const [adding, setAdding] = useState(false);
  const entries: [string, Json][] = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
  return (
    <ul class="tree">
      {entries.map(([k, v]) => (
        <li key={k}>
          <Node name={k} value={v} path={[...path, k]} run={run} />
        </li>
      ))}
      {entries.length === 0 && !adding && <li class="muted tree-empty">{Array.isArray(value) ? "empty list" : "empty"}</li>}
      <li>
        {adding ? (
          <AddForm
            isArray={Array.isArray(value)}
            onCancel={() => setAdding(false)}
            onAdd={async (key, v) => {
              await (Array.isArray(value)
                ? run({ op: "push", path: formatPointer(path), value: v })
                : run({ op: "set", path: formatPointer([...path, key]), value: v }));
              setAdding(false);
            }}
          />
        ) : (
          <button type="button" class="tree-add" onClick={() => setAdding(true)}>
            <Icon name="plus" size={12} /> {Array.isArray(value) ? "item" : "key"}
          </button>
        )}
      </li>
    </ul>
  );
}

function Node({ name, value, path, run }: { name: string; value: Json; path: string[]; run: Run }) {
  const [open, setOpen] = useState(path.length < 2);
  const [editing, setEditing] = useState(false);
  const ptr = formatPointer(path);
  const del = path.length > 0 ? () => run({ op: "del", path: ptr }) : null;

  if (isContainer(value)) {
    const size = Array.isArray(value) ? value.length : Object.keys(value).length;
    return (
      <div class="node">
        <div class="node-row">
          <button type="button" class="node-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span class={`caret${open ? " open" : ""}`}>▸</span>
            <span class="node-key">{name}</span>
            <span class="muted">{Array.isArray(value) ? `[${size}]` : `{${size}}`}</span>
          </button>
          {del && <RowActions onDelete={del} />}
        </div>
        {open && <Children value={value} path={path} run={run} />}
      </div>
    );
  }

  return (
    <div class="node node-row">
      <span class="node-key">{name}</span>
      {editing ? (
        <ValueInput
          initial={JSON.stringify(value)}
          onCancel={() => setEditing(false)}
          onSave={async (v) => {
            await run({ op: "set", path: ptr, value: v });
            setEditing(false);
          }}
        />
      ) : (
        <button type="button" class={`node-value v-${value === null ? "null" : typeof value}`} title="Edit" onClick={() => setEditing(true)}>
          {JSON.stringify(value)}
        </button>
      )}
      {del && !editing && <RowActions onDelete={del} />}
    </div>
  );
}

function RowActions({ onDelete }: { onDelete: () => void }) {
  return (
    <span class="row-actions">
      <Button variant="ghost" icon="trash" title="Delete" aria-label="Delete" onClick={onDelete} />
    </span>
  );
}

function ValueInput({ initial, onSave, onCancel }: { initial: string; onSave: (v: Json) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  return (
    <form
      class="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(parseLoose(text));
      }}
    >
      <input
        class="mono"
        value={text}
        aria-label="Value (JSON)"
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        autoFocus
      />
    </form>
  );
}

function AddForm({ isArray, onAdd, onCancel }: { isArray: boolean; onAdd: (key: string, v: Json) => Promise<void>; onCancel: () => void }) {
  const [key, setKey] = useState("");
  const [val, setVal] = useState("");
  return (
    <form
      class="inline-form add-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isArray && !key) return;
        void onAdd(key, parseLoose(val));
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      {!isArray && <input placeholder="key" aria-label="Key" value={key} onInput={(e) => setKey(e.currentTarget.value)} autoFocus />}
      <input
        class="mono"
        placeholder='value, e.g. "hi", 3, {}'
        aria-label="Value (JSON)"
        value={val}
        onInput={(e) => setVal(e.currentTarget.value)}
        autoFocus={isArray}
      />
      <Button type="submit" variant="primary">
        Add
      </Button>
      <Button onClick={onCancel}>Cancel</Button>
    </form>
  );
}
