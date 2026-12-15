# Item references

Store plain Markdown in the body. `ID` stands for the entire 32-character
signed item ID, never a slug, share token or capability.

| Mode | Markdown |
| --- | --- |
| inline | `[label](gunk:ID)` |
| preview | `![label](gunk:ID#preview)` |
| embed | `![label](gunk:ID#embed)` |
| app | `![label](gunk:ID#app)` |

From `@gunk/shared`, `formatReference(id, label, mode = "inline")` escapes a
plain-text label, replacing control characters with spaces. `parseReferences(body)`
returns `GunkReference[]` in source order; `scanReferences(body)` iterates them.
Each has `id`, `label` (plain text, not HTML), `mode`, and UTF-16 offsets
`from` (inclusive) and `to` (exclusive). Use single-line labels with escaped
brackets. This is a scanner for canonical syntax, not full CommonMark: use
backtick spans, top-level backtick/tilde fences or four-space indentation
for code. The scanner checks ID shape only. A reference never conveys access.

Authenticated `GET /api/items/:id/links` returns `ItemLinks`:
`{ outgoing: LinkedItem[], backlinks: LinkedItem[] }`. Each neighbor includes
`id`, `title`, `excerpt` (opening Markdown), `hasIndexHtml`, `fileCount` and
`updatedAt`. Both ends must be readable. Missing, inaccessible and deleted
neighbors are omitted without placeholders or counts. Modes and labels stay
in the body. Resolve content through normal authenticated endpoints.

Edges are distinct, exclude self, and index the first 4096 distinct target IDs
per body. Each direction selects up to 100 catalog-visible neighbors in ascending
ID order before live checks. `?after=ID` advances both lists exclusively;
page each direction independently using its last ID. Results are eventually
consistent like excerpts (normally within five seconds of an edit); old
items reindex on first wake, not via a store-wide scan.
