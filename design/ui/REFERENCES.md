# References for round 3

Two references the user named: code.storage and iA Writer. What each one does,
measured from the live sites on 2026-12-03, and what the round 3 looks take
from it.

## code.storage

Fetched the HTML and both stylesheets, and read the computed styles in
Chromium, light and dark.

- **Type.** The whole page is one monospace, Berkeley Mono, at
  `12px / 20px`. Headings are the body size in bold (700) and set in capitals,
  with a grey `#` or `##` in front: `# GIT INFRASTRUCTURE AT SCALE`. There is
  one size and two weights. The dashboard switches the UI to Geist Sans at
  13px/20px; the marketing page doesn't use it.
- **Colour.** The page is near-white (`#fff`, panels at about `#f7f7f7`) with
  text at `#070707`. In dark mode the page is `#070707` and the text is
  `#e8e8ea`. Greys come from one mid grey, `#8e8e95`, mixed with white or
  black in steps (`--color-gray020` to `--color-gray980`). Borders are the
  text colour at 5, 8, 10 or 15% opacity.
- **Accent.** Links are the only colour: `#297cd7` (dark mode `#69b1ff`),
  underlined in the same blue at 50% opacity.
- **Surfaces.** No shadows and no cards. Navigation is bracketed text,
  `[ DOCS ]`, `[ LOG IN / SIGN UP ]`. Tables are drawn in ASCII (`+---+`,
  `| … |`). Small ornaments such as `~*~` sit between sections. The only
  filled shapes are tooltip labels in inverted colours (black on white).
- **Spacing.** Everything sits on the 20px line grid: paragraphs are a blank
  line apart, sections two.
- **Whimsy.** The logo is a chrome blob, "YOUR CODE IS A BLOB". The playful
  part is the object and the captions, never the controls.

Berkeley Mono is a commercial font, so it can't ship. The open font closest
to its look is **Geist Mono** (OFL, from Vercel, which code.storage already
loads as Geist Sans for its dashboard).

## iA Writer

Looked at ia.net/writer, light and dark, with its computed styles, and at
the app as the site shows it.

- **Type.** The editor is iA Writer Mono at about 18.4px with a 1.67 line
  height (30.7px), weight 450. In the app, a heading is the same size as the
  body, bold, with its `#` marks left in grey in the margin. Bold and the
  mark do the work; size doesn't change.
- **Fonts.** iA Writer Mono (every character one width), Duo (`m`, `w` and
  `M`, `W` get one and a half widths, so prose reads better) and Quattro
  (four widths, nearly proportional). All three are modified IBM Plex, SIL
  OFL, at github.com/iaolo/iA-Fonts, with webfonts in Regular, Italic, Bold
  and Bold Italic.
- **Colour.** Text `#1a1a1a` on `#f9f9f9` (the editor sits on `#f4f4f4`);
  dark mode is `#dedede` on `#141414`. No tints, no greys beyond a muted text
  colour for syntax marks.
- **Accent.** One cyan, `#00c3ff`: the caret, the selection and the one
  button. Nothing else is coloured.
- **Surfaces.** No borders inside the editor, a wide measure (about 64
  characters) with generous margins, and the chrome is a title and nothing
  else.
- **Whimsy.** Hardly any: the blinking cyan caret.

## What round 3 takes

- One font for the whole UI, a monospace or duospace, and the editor and the
  preview in the same one. The looks vary the font: iA Writer Mono, Duo,
  Quattro and Geist Mono.
- Two sizes at most: one for the UI and lists, one for the document.
  Headings are that size in bold, with a grey `#` mark in the preview as in
  the editor. Two weights, 400 and 700.
- Near-white and near-black pages; greys from one muted text colour and the
  text colour at low opacity. No shadows. A hairline only where something
  floats over the page (popovers, dialogs).
- One accent, used for the live dot, links, the primary action, the caret,
  the selection and the logo. The looks try the blob's green, iA's cyan and
  code.storage's blue.
- The logo is the blob, flat, in the accent colour, with no highlight.
- From code.storage: bracketed text buttons and capital headings, in the
  densest look only. From iA: large type with a generous measure, in the
  most spacious one.

## Fonts in `public/fonts/`

- iA Writer Mono, Duo and Quattro: Regular and Bold, the unmodified woff2
  files from iA's repository. The license reserves the name "iA Writer", so
  they are not subset or renamed (`iA-Fonts-LICENSE.md`).
- Geist Mono: the Latin subset of the variable font (400 to 700), OFL.

## Paramount (round 4)

The user asked for the colours of the vim theme Paramount
(github.com/owickstrom/vim-colors-paramount, MIT, after pencil and off).
`ink-paramount` uses its palette as the theme maps it, in IBM Plex Mono:

| role | light | dark | Paramount group |
|---|---|---|---|
| page, text | `#FFFFFF`, `#262626` | `#000000`, `#C6C6C6` | Normal |
| muted text | `#767676` | `#767676` | Statement, PreProc |
| tinted areas, hover | `#EEEEEE` | `#303030` | StatusLine, CursorLine |
| faint marks (`#`, list dashes) | `#A8A8A8` | `#4E4E4E` | Comment, LineNr |
| accent | `#AF5FD7` | `#A790D5` | Constant, Cursor, Visual |
| destructive | `#C30771` | `#E32791` | Error |

Like Paramount's Visual, the selection is the purple itself with the text
kept in the normal colour. Filled purple (New note, the cursor) carries
Normal's text colour, as Paramount's Cursor and PmenuSel do.

## Flux UI's greys (round 5)

`ink-system` now uses Tailwind's zinc, Flux UI's default grey: white pages
with `zinc-50` panes, text `zinc-800`, muted `zinc-500`, hairlines `zinc-200`
in light; `zinc-800` pages with `zinc-900` panes, white text, `zinc-400`
muted and white at 10% for hairlines and fields in dark (as Flux's content
area and sidebar). Fields are Flux's: white with a hairline in light, a
translucent fill in dark. The accent stays ink-plex's purple; destructive
is Tailwind's red-600 / red-400.

## What shipped

`ink-system`, flattened into `packages/web/src/styles.css`: the system UI
font, Flux's zinc greys, ink-plex's purple as the one accent (the logo
flat, without its highlight), and Delete in the confirm dialog as the text
colour inverted rather than red. No web fonts ship.

## Linear's Documents (round 6)

The user asked for the look of Linear's Documents (stills and a screen
recording of a new document). What it does, and what Goop takes:

- **Index.** White cards in a grid on a soft grey canvas, fixed height, a
  hairline and a very soft shadow, about 10px corners. Each card: a small doc
  icon, the title in medium weight (two lines, then an ellipsis), a muted
  "Updated just now", then a small rendered preview of the body (headings,
  paragraphs, bullets) that fades out toward the bottom edge. Above them,
  pill-shaped filter tabs, the chosen one filled grey.
- **Document.** A thin top bar of breadcrumbs ("My documents › New
  document") and quiet icons on the right. Below, one centred column: a doc
  icon, a large bold title typed inline, "Created just now" in muted text,
  then the body in a proportional font with generous line height. No chrome
  around the text. A new document opens with its title focused.

Goop keeps its zinc greys and the one purple. The canvas is `zinc-100`
(`zinc-900` in dark) with cards in the page colour; previews come from
`IndexRow.excerpt` through a small reader (`lib/excerpt.ts`) that makes
nodes, never HTML. The filters are pills (lifecycle) and pill-shaped selects
(link access, tag); the per-card actions sit in a "…" menu that shows on
hover. The item page's title is a textarea at the top of the document
column; Enter moves on to the body. The editor grows with its text inside
the column's scroll, headings step up in size, and blank lines between
paragraphs are drawn at half height so the Markdown reads like a document.
The preview and data pane is hidden until the bar's panel button shows it.
