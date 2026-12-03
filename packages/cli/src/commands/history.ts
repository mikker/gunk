import type { HistoryEntry } from "@toilet/shared";
import { itemPath } from "../client";
import { type Command, itemRef } from "../context";
import { relTime, table } from "../format";

export const history: Command = {
  name: "history",
  usage: "<item>",
  summary: "List snapshots of the body and data (newest first) to restore from",
  flags: {},
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const client = await ctx.client();
    const entries = await client.json<HistoryEntry[]>("GET", itemPath(item, "/history"));
    ctx.result(entries, () =>
      entries.length === 0
        ? "No history yet."
        : table(
            entries.map((h) => [h.id, relTime(h.createdAt), h.actor, `t${h.textRev} d${h.dataRev}`, h.preview.replace(/\s+/g, " ").slice(0, 60)]),
            ["ID", "WHEN", "BY", "REVS", "PREVIEW"],
          ),
    );
  },
};

export const restore: Command = {
  name: "restore",
  usage: "<item> <historyId>",
  summary: "Restore the body and data from a history snapshot (itself undoable)",
  flags: {},
  args: [2, 2],
  async run(ctx) {
    const [rawItem, historyId] = ctx.args.positionals as [string, string];
    const item = itemRef(rawItem);
    const client = await ctx.client();
    const r = await client.json<{ textRev: number; dataRev: number }>("POST", itemPath(item, "/restore"), { json: { historyId } });
    ctx.result({ id: item, historyId, ...r }, () => `Restored ${historyId} (text rev ${r.textRev}, data rev ${r.dataRev}).`);
  },
};
