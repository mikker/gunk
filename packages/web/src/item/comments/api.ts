// How the comment store talks to the server: /api/items/:item/comments.

import type { CommentThread } from "@gunk/shared";
import { api, ApiError } from "../../lib/api";
import { toastError } from "../../ui/kit";
import type { Change, Send } from "./store";

/** The store's send, retryable and failed arguments for item `id`. */
export function commentSender(id: string): [Send, (e: unknown) => boolean, (e: unknown) => void] {
  const base = `/api/items/${encodeURIComponent(id)}/comments`;
  const send = (c: Change): Promise<CommentThread> => {
    switch (c.kind) {
      case "add": {
        const { id: thread, anchor, quote, comments } = c.thread;
        return api<CommentThread>(base, { method: "POST", json: { id: thread, anchor, quote, text: comments[0]!.text } });
      }
      case "reply":
        return api<CommentThread>(`${base}/${encodeURIComponent(c.thread)}`, { method: "PATCH", json: { reply: c.comment.text, id: c.comment.id } });
      case "resolve":
        return api<CommentThread>(`${base}/${encodeURIComponent(c.thread)}`, { method: "PATCH", json: { resolved: c.resolved } });
    }
  };
  // Offline (fetch throws) or a server hiccup: try again. A refusal (4xx) won't change.
  const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500 || e.status === 429 || e.status === 408;
  return [send, retryable, toastError];
}
