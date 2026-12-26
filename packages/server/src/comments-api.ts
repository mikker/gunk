// /api/items/:item/comments (shared/src/comments.ts):
//   GET                    { threads: CommentThread[] }
//   POST                   NewComment                -> 201 CommentThread (also for a retried id)
//   PATCH …/comments/:id   { reply, id? } | { resolved } | { text, comment? } -> CommentThread

import { GunkError, parseCommentChange, parseNewComment, type ApiRoute, type Caller, type CommentsResponse, type ItemDORpc } from "@gunk/shared";
import { json, readJsonObject, unwrap } from "./context";

/** Comment bodies are small: a comment, a quote and an anchor. */
const MAX_BODY = 64 * 1024;

export async function handleComments(
  route: Extract<ApiRoute, { name: "item.comments" | "item.comment" }>,
  request: Request,
  item: ItemDORpc,
  caller: Caller,
): Promise<Response> {
  if (route.name === "item.comments" && request.method !== "POST") {
    return json({ threads: unwrap(await item.listComments(caller)) } satisfies CommentsResponse);
  }
  const body = await readJsonObject(request, MAX_BODY);
  if (route.name === "item.comments") {
    const input = parseNewComment(body);
    if (!input.ok) throw new GunkError("bad_request", input.message);
    return json(unwrap(await item.addComment(caller, input.value)), 201);
  }
  const change = parseCommentChange(body);
  if (!change.ok) throw new GunkError("bad_request", change.message);
  return json(unwrap(await item.updateComment(caller, route.thread, change.value)));
}
