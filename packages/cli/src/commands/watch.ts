import { CLOSE, type Peer, type ServerMessage, type TextDelta } from "@toilet/shared";
import { bool, int, str, UsageError } from "../args";
import { type Command, type Ctx, itemRef, openCapability } from "../context";

export const watch: Command = {
  name: "watch",
  usage: "<item> [--data] [--text] [--presence] [--as <name>] [--count n]",
  summary: "Stream live changes: data ops, text deltas and presence (NDJSON with --json)",
  help:
    "Subscribes to everything unless some of --data/--text/--presence are given. --as shows you to peers by name.\n" +
    "--count n exits after n messages following the hello. Reconnects on restarts; exits when access is revoked or the item is deleted.",
  flags: {
    data: { type: "boolean" },
    text: { type: "boolean" },
    presence: { type: "boolean" },
    as: { type: "string" },
    count: { type: "string" },
  },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const picked = (["data", "text", "presence"] as const).filter((s) => bool(ctx.args, s));
    const subscribe = (picked.length ? picked : ["data", "text", "presence"]).join(",");
    const count = int(ctx.args, "count");
    if (count === 0) throw new UsageError("--count must be at least 1");
    const name = str(ctx.args, "as");
    const client = await ctx.client();

    let seen = 0;
    let backoff = 500;
    for (;;) {
      const cap = await openCapability(client, item, { role: name ? "write" : "read", ttl: "1d" });
      const url = cap.url.replace(/^http/, "ws") + `_ws?subscribe=${subscribe}`;
      const end = await session(ctx, url, name, () => {
        seen++;
        return count !== undefined && seen >= count;
      }, () => (backoff = 500));
      if (end.done) return;
      if (end.code === CLOSE.forbidden || end.code === CLOSE.notFound || end.code === CLOSE.goingAway) {
        throw new Error(`connection closed: ${closeReason(end.code)}${end.reason ? ` (${end.reason})` : ""}`);
      }
      ctx.io.stderr(`disconnected (${end.code}); reconnecting…\n`);
      await Bun.sleep(backoff);
      backoff = Math.min(backoff * 2, 10_000);
    }
  },
};

function closeReason(code: number): string {
  if (code === CLOSE.forbidden) return "access revoked";
  if (code === CLOSE.notFound) return "item not found";
  if (code === CLOSE.goingAway) return "item deleted or expired";
  return `code ${code}`;
}

type End = { done: true } | { done: false; code: number; reason: string };

/** One socket's life. `onMessage` returns true to stop. */
function session(ctx: Ctx, url: string, name: string | undefined, onMessage: () => boolean, onOpen: () => void): Promise<End> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let finished = false;
    const finish = (e: End) => {
      if (finished) return;
      finished = true;
      process.off("SIGINT", onInt);
      resolve(e);
    };
    const onInt = () => {
      ws.close(1000);
      finish({ done: true });
    };
    process.on("SIGINT", onInt);
    ws.onopen = () => {
      onOpen();
      if (name) ws.send(JSON.stringify({ type: "presence", state: { name } }));
    };
    ws.onmessage = (ev) => {
      const raw = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
      let m: ServerMessage;
      try {
        m = JSON.parse(raw) as ServerMessage;
      } catch {
        return;
      }
      if (ctx.json) ctx.line(JSON.stringify(m));
      else ctx.line(describe(m));
      if (m.type !== "hello" && onMessage()) {
        ws.close(1000);
        finish({ done: true });
      }
    };
    ws.onclose = (ev) => finish({ done: false, code: ev.code, reason: ev.reason });
  });
}

/** One human line per server message. */
export function describe(m: ServerMessage): string {
  switch (m.type) {
    case "hello":
      return `connected as ${m.role} · data rev ${m.dataRev} · text rev ${m.textRev} · ${m.peers.length} peer${m.peers.length === 1 ? "" : "s"}`;
    case "op":
      return `data ${m.dataRev} ${m.op} ${m.path || "/"}${m.op === "del" ? "" : ` ${clip(JSON.stringify(m.value))}`}  (${m.actor})`;
    case "text_delta":
      return `text ${m.textRev} ${describeDelta(m.delta)}  (${m.actor})`;
    case "presence":
      return `peers: ${m.peers.map(describePeer).join(", ") || "none"}`;
    case "ack":
      return `ack ${m.id}`;
    case "error":
      return `error ${m.code}: ${m.message}`;
  }
}

export function describeDelta(delta: TextDelta): string {
  let pos = 0;
  const parts: string[] = [];
  for (const d of delta) {
    if ("retain" in d) pos += d.retain;
    else if ("insert" in d) {
      parts.push(`@${pos} +${clip(JSON.stringify(d.insert))}`);
      pos += d.insert.length;
    } else parts.push(`@${pos} -${d.delete}`);
  }
  return parts.join(" ") || "(no change)";
}

function describePeer(p: Peer): string {
  const n = p.state.name;
  return typeof n === "string" ? `${p.actor} "${n}"` : p.actor;
}

function clip(s: string, max = 120): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}
