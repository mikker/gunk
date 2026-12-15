import { CLOSE, type ItemResponse, type PublicItemMeta, type OpenResponse, type ServerMessage, type TextDelta } from "@gunk/shared";
import { api, ApiError } from "../lib/api";
import { wsUrl } from "../lib/cap";

export type Snapshot = { html: string; icon?: PublicItemMeta["icon"] } | "waiting" | "loading" | "retrying" | "unavailable";
type Paint = (snapshot: Snapshot) => void;
type Read = {
  id: string;
  listeners: Set<Paint>;
  snapshot: Snapshot;
  stop?: () => void;
  retry?: ReturnType<typeof setTimeout>;
  delay: number;
};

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
function connect(id: string, render: (text: string) => string, paint: Paint, failed: (retry: boolean) => void) {
  const controller = new AbortController();
  const {signal} = controller;
  let socket: WebSocket | undefined;
  let icon: PublicItemMeta["icon"];
  let body = "", rev = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => failed(true), 15000);
  function rejected(error: unknown) {
    if (signal.aborted) return;
    failed(!(error instanceof ApiError) || error.status >= 500 || error.status === 408 || error.status === 429);
  }
  function update() {
    clearTimeout(timeout);
    timer ??= setTimeout(() => {
      timer = undefined;
      try { paint({icon, html: render(body)}); } catch { failed(false); }
    }, 100);
  }
  async function open() {
    const path = `/api/items/${id}`;
    const cap = await api<OpenResponse>(`${path}/open`, {method:"POST", json:{role:"read"}, signal});
    if (signal.aborted) return;
    if (cap.role !== "read") return failed(false);
    socket = new WebSocket(wsUrl(cap.url, "_ws?subscribe=text"));
    socket.onclose = ({code}) => failed(
      [1001, 1005, 1006, 1011, CLOSE.restart, 1013, 1014, CLOSE.rateLimited].includes(code),
    );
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
          // Hello carries text only. Never delay or fail the live body for an icon.
          void fetch(`${cap.url}_meta`, {signal, credentials:"omit"}).then(async response => {
            if (!response.ok) return;
            const meta: PublicItemMeta = await response.json();
            if (signal.aborted || !meta.icon) return;
            icon = meta.icon;
            update();
          }).catch(() => {});
          body = msg.text;
          rev = msg.textRev;
          update();
        } else {
          void api<ItemResponse>(`${path}?data=0`, {signal}).then(result => {
            if (signal.aborted) return;
            icon = result.item.icon;
            body = result.body ?? "";
            rev = result.textRev;
            pending.forEach(edit);
            pending.length = 0;
            update();
          }).catch(rejected);
        }
      }
    };
  }
  void open().catch(rejected);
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

function paint(read: Read, snapshot: Snapshot) {
  read.snapshot = snapshot;
  for (const listener of read.listeners) listener(snapshot);
}

// Per editor. A visible target has one lease across all its copies. Only
// connecting/live reads occupy slots; a retry rejoins the queue after backoff.
export function embedReads(render: (text: string) => string) {
  const reads = new Map<string, Read>();
  const active = new Set<Read>();
  const limit = 4;
  function stop(read: Read) {
    clearTimeout(read.retry);
    read.stop?.();
    read.stop = undefined;
    active.delete(read);
  }
  function start(read: Read) {
    active.add(read);
    paint(read, "loading");
    read.stop = connect(read.id, render, snapshot => {
      read.delay = 500;
      paint(read, snapshot);
    }, retry => {
      stop(read);
      paint(read, retry ? "retrying" : "unavailable");
      if (retry) {
        read.retry = setTimeout(() => {
          paint(read, "waiting");
          pump();
        }, read.delay);
        read.delay = Math.min(read.delay * 2, 15000);
      }
      pump();
    });
  }
  function pump() {
    for (const read of reads.values()) {
      if (active.size >= limit) break;
      if (read.snapshot === "waiting") start(read);
    }
  }
  return (id: string, listener: Paint) => {
    const read: Read = reads.get(id) ?? {id, listeners:new Set(), snapshot:"waiting", delay:500};
    reads.set(id, read);
    read.listeners.add(listener);
    listener(read.snapshot);
    pump();
    return {
      activate() {
        if (read.snapshot !== "waiting") return;
        const oldest = active.values().next().value;
        if (active.size >= limit && oldest) {
          stop(oldest);
          paint(oldest, "waiting");
        }
        start(read);
      },
      release() {
        read.listeners.delete(listener);
        if (read.listeners.size) return;
        reads.delete(id);
        stop(read);
        queueMicrotask(pump);
      },
    };
  };
}
