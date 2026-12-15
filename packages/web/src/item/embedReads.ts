import type { ItemResponse, OpenResponse, ServerMessage, TextDelta } from "@gunk/shared";
import { api } from "../lib/api";
import { wsUrl } from "../lib/cap";

export type Snapshot = { html: string } | "waiting" | "loading" | "unavailable";
type Paint = (snapshot: Snapshot) => void;
type Read = { listeners: Set<Paint>; snapshot: Snapshot; stop?: () => void };

function apply(text: string, delta: TextDelta) {
  let result = "", pos = 0;
  for (const op of delta) {
    if ("insert" in op) result += op.insert;
    else if ("delete" in op) pos += op.delete;
    else {
      result += text.slice(pos, pos + op.retain);
      pos += op.retain;
    }
  }
  return result + text.slice(pos);
}

// No ItemSession: no write grant, presence, outgoing frames or shared credentials.
function connect(id: string, render: (text: string) => string, paint: Paint, failed: () => void) {
  const controller = new AbortController();
  const {signal} = controller;
  let socket: WebSocket | undefined;
  let body = "", rev = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(failed, 15000);
  function update() {
    clearTimeout(timeout);
    timer ??= setTimeout(() => {
      timer = undefined;
      try { paint({html: render(body)}); } catch { failed(); }
    }, 100);
  }
  async function open() {
    const path = `/api/items/${id}`;
    const cap = await api<OpenResponse>(`${path}/open`, {method:"POST", json:{role:"read"}, signal});
    if (signal.aborted || cap.role !== "read") return failed();
    socket = new WebSocket(wsUrl(cap.url, "_ws?subscribe=text"));
    socket.onclose = failed;
    // A large hello omits the body. Buffer intervening edits until the HTTP
    // snapshot arrives, skipping revisions already included in that snapshot.
    const pending: Extract<ServerMessage, {type:"text_delta"}>[] = [];
    function edit(msg: typeof pending[number]) {
      if (msg.textRev <= rev) return;
      body = apply(body, msg.delta);
      rev = msg.textRev;
      update();
    }
    socket.onmessage = ({data}) => {
      if (signal.aborted) return;
      const msg: ServerMessage = JSON.parse(data);
      if (msg.type === "text_delta") {
        if (rev < 0) pending.push(msg); else edit(msg);
      } else if (msg.type === "hello") {
        if (msg.text !== null) {
          body = msg.text;
          rev = msg.textRev;
          update();
        } else {
          void api<ItemResponse>(`${path}?data=0`, {signal}).then(result => {
            if (signal.aborted) return;
            body = result.body ?? "";
            rev = result.textRev;
            pending.forEach(edit);
            pending.length = 0;
            update();
          }).catch(failed);
        }
      }
    };
  }
  void open().catch(failed);
  return () => {
    controller.abort();
    clearTimeout(timeout);
    clearTimeout(timer);
    if (socket) {
      socket.onclose = socket.onmessage = null;
      socket.close();
    }
  };
}

// Per editor. Only intersecting widgets hold a lease. Failed reads release
// their slot immediately and aren't retried until they leave and re-enter.
export function embedReads(render: (text: string) => string) {
  const reads = new Map<string, Read>();
  let active = 0;
  function pump() {
    for (const [id, read] of reads) {
      if (active >= 4) break;
      if (read.snapshot !== "waiting") continue;
      active++;
      const paint: Paint = snapshot => {
        read.snapshot = snapshot;
        for (const listener of read.listeners) listener(snapshot);
      };
      paint("loading");
      read.stop = connect(id, render, paint, () => {
        if (!read.stop) return;
        read.stop();
        read.stop = undefined;
        active--;
        paint("unavailable");
        pump();
      });
    }
  }
  return (id: string, listener: Paint) => {
    let read = reads.get(id);
    if (!read) reads.set(id, read = {listeners:new Set(), snapshot:"waiting"});
    read.listeners.add(listener);
    listener(read.snapshot);
    pump();
    return () => {
      read.listeners.delete(listener);
      if (read.listeners.size) return;
      reads.delete(id);
      if (read.stop) {
        read.stop();
        read.stop = undefined;
        active--;
        queueMicrotask(pump);
      }
    };
  };
}
