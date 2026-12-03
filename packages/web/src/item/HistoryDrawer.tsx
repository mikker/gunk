// History: the snapshot ring (D8), with restore.

import type { HistoryEntry } from "@toilet/shared";
import { useEffect, useState } from "preact/hooks";
import { Api } from "../lib/api";
import { relativeTime } from "../lib/format";
import { Button, confirmDialog, toast, toastError } from "../ui/kit";

export function HistoryDrawer({ id }: { id: string }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);

  const load = () =>
    Api.history(id)
      .then(setEntries)
      .catch((e) => {
        toastError(e);
        setEntries([]);
      });

  useEffect(() => void load(), [id]);

  const restore = async (h: HistoryEntry) => {
    const ok = await confirmDialog({
      title: `Restore the version from ${relativeTime(h.createdAt)}?`,
      body: "The body and data go back to this snapshot. Open editors follow along, and the current state is kept in history.",
      confirm: "Restore",
    });
    if (!ok) return;
    try {
      await Api.restore(id, h.id);
      toast("Restored");
      void load();
    } catch (e) {
      toastError(e);
    }
  };

  if (entries === null) return <p class="muted">Loading…</p>;
  if (entries.length === 0) return <p class="muted">No snapshots yet. They're taken as you work, at most every ten minutes.</p>;
  return (
    <ul class="history">
      {entries.map((h) => (
        <li key={h.id}>
          <div class="history-head">
            <span title={new Date(h.createdAt).toLocaleString()}>{relativeTime(h.createdAt)}</span>
            <span class="muted">{h.actor}</span>
            <Button onClick={() => restore(h)}>Restore</Button>
          </div>
          <p class="history-preview">{h.preview || <span class="muted">(empty body)</span>}</p>
        </li>
      ))}
    </ul>
  );
}
