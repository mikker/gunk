# Review: agent file edits, fork, comments

Reviewed `56954ca..main` (18 commits, landed together). Severity: **high** (data
or access wrong for real users), **medium** (wrong in a plausible case),
**low** (edge, polish, simplicity). Line numbers are as of this branch.

## Fixed here

| Sev | Where | What | Fix |
|---|---|---|---|
| medium | `web/src/item/comments/Composer.tsx` (`begin`, `post`) | The composer kept the selection's offsets and took the Yjs anchor only when the comment was posted. Text typed by anyone while the comment was being written shifted the offsets, so the thread was anchored to the wrong text (and the server then took its quote from that text). Reproduced in Playwright: "very quic" instead of "brown fox". The code comment claimed the opposite. | Anchor when the composer opens; the popup and the caret after posting follow the anchor. Test: `comments.spec.ts` "the comment stays on the selected text when others edit while it's typed". |
| medium | `web/src/actions/keys.ts` `matchesKeys` | The key-code fallback for ⌥ chords also matched Ctrl+Alt off a Mac, which is AltGr: on a German layout AltGr+M (µ) opened the comment composer instead of typing µ (and other alt letter chords would do the same). | Match by code only with ⌘ (the Mac case it was for). Test in `keys.test.ts`. |
| low | `server/src/fork.ts` `forkTitle` | A 200-character title became 207 characters with " (fork)", past `LIMITS.titleMaxLength`, which every other path enforces. | Cut the base to make room. Test in `fork.workers.test.ts`. |
| low | `web/src/item/comments/CommentsDrawer.tsx` empty state | Told readers who can't comment to "Select text in the document to comment on it". | Only commenters get the hint. |
| low | `web/src/item/comments/comments.css:6` | `light-dark()` with the same colour on both sides. | Plain value. |

## Checked and fine

- **Contracts:** every `shared/` change is additive and in a `contract:` commit
  (`226ffd1`, `b7098c3`, `bcdc570`, `61044a6`); `ALL_SUBSCRIPTIONS` is unchanged
  (comments are opt-in), nothing removed or renamed.
- **Fork access:** `/api` builds the caller from the principal only, so a
  capability or link can't be used to fork; read-only tokens are refused by
  `handleApi`; `createAccess` refuses teams the caller isn't in; a team token's
  fork goes to its team. `files` and `forkedFrom` are not read from the body of
  `POST /api/items` (`createItem` whitelists) nor passed by MCP `item_create`
  (`pick`), so no caller can name R2 keys or fake a `forkedFrom`. Copies go
  under a freshly minted ID and are deleted on every failure path that runs
  (copy error, slug taken, ItemDO refusal, throw).
- **Agent files:** paths go through `normalizeFilePath` (traversal, reserved
  names); the item is the conversation's, never an argument; the Caller is
  rebuilt from IndexDO per call with the run's scope; changes need
  `checkFileUpload`'s member + write (D4); reads list the manifest with the
  user's caller before touching R2; binaries and >1 MB files are refused.
- **Comments:** attribution comes from the Worker's `Caller.by`, not the body;
  `checkCommenter` refuses capabilities, links and read-only tokens; resolving
  others' needs write (D5); text is rendered as JSX text (no HTML); the `_ws`
  `comments` subscription gives exactly what `listComments` gives the same
  grant (link visitors read, per D5); anchors from clients are checked to
  point into the body's own `Y.Text`; sizes are capped (text, threads,
  comments per thread, 1 MB per item, 64 KB request).
- **Seams:** 13 MCP tools in `TOOLS`, smoke and tests agree; routes
  `item.fork`, `item.comments`, `item.comment` don't collide; shortcuts
  ⌘K, ⌘J, ⌘\, ⌘⌥M are distinct; `ItemPage` drawer union covers all four.

## Left open (for the Lead)

| Sev | Where | What | Why it matters | Suggested fix |
|---|---|---|---|---|
| medium | `server/src/files.ts:81`, `:125`, `:130` | `If-Match` / `If-None-Match: *` are checked against the manifest in `checkFileUpload`, then the bytes go to R2 unconditionally. Two writers who both pass the check in that window both write; the last R2 put wins and the manifest records whichever `putFile` lands last. The agent's Undo (`before` text) and its "changed meanwhile" guarantee rely on this precondition. | Narrow window, but it's the one the agent-files design says it closes. | Pass `onlyIf: { etagMatches }` to `bucket.put` when there's an etag (R2 refuses with `null`; answer conflict). For `If-None-Match: *` R2 has no exact equivalent; an `uploadedBefore`-style check or leaving it to the manifest is a judgement call. |
| low | `server/src/fork.ts:30`, `:89` | Copies are written under the new ID before the item exists. If the isolate dies mid-fork (deploy, CPU limit, eviction), the `undo` never runs and the copies stay in R2 under an ID with no ItemDO: unreachable, never swept, counted in the bucket. | Orphaned storage, no exposure. | A sweep of `items/<id>/` prefixes with no live item (the same sweep AGENTS.md says is missing for agent conversations), or copy after `create` with a "copying" state. |
| low | `server/src/comments.ts:4` | Comments aren't in exports or history; an export/import round trip, or a restore, keeps or loses them silently (restore keeps them; their anchors may detach). | Users may expect comments to come along with an exported item. | Decide whether exports carry comments; document either way. |
| low | `server/src/comments.ts:137` | The 1 MB per-item cap counts `LENGTH(json)`, i.e. characters, not bytes. | Up to ~4 MB of UTF-8 in the worst case. | `LENGTH(CAST(json AS BLOB))`. Harmless as is. |
| low | `cli/src/commands/comments.ts:64`, `cli/src/commands/watch.ts:135` | Comment text and quotes are printed raw to the terminal. View-only members and agents can now put text on another person's terminal, including escape sequences. Titles were already printed raw, but only editors write them. | Terminal escape injection (cursor games, fake output, OSC links). | Strip C0/C1 control characters (except newline in full output) in the CLI's printers. |
| low | `web/src/actions/item.ts:148` | ⌘⌥M as someone who can't comment toasts "Select some text to comment on." | Misleading in a rare state (no `uid`). | Only enable the action when the page can comment. |
| low | `server/src/comment-anchors.ts:10`, `web/src/item/comments/anchors.ts:8` | The anchor encoding is written twice (server and web). | Two copies of one format. Shared can't import yjs (no deps), so this is the price of the rule; worth a cross-reference test if it changes. | None now. |
| low | `server/src/agent-files.ts:174` vs `files.ts` `deleteFile` | The agent's delete repeats "manifest, then R2 delete". | Two lines; extracting a helper wouldn't make either simpler. | None. |
