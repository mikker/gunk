# Gunk web UI audit

Scope: `packages/web` (login, dashboard, item page and its drawers, popovers,
dialogs and toasts, the missing page), plus what the server renders for a
browser: the fallback page for an item without `index.html`
(`packages/server/src/artifact.ts`, `renderIndexPage`, and `markdown.ts`) and
the artifact error bodies (`artifact.ts`).

Rule ids:

- **U*n*** is rule *n* of the unslop skill (U13 em dashes, U14 colons, U19
  curly quotes, U27 say what it does, U29 active voice, U11 synonym cycling,
  U33 over-compression, U32 mannered prose).
- **C*n*** is rung *n* of the clean-copy ladder (C1 needn't surface, C2 the
  label already says it, C3 pre-empts a worry, C4 rewrite or delete).
- **keep** means the string passes; it's listed so the inventory is complete.

## Top 10 findings

1. **Three names for one setting (U11).** Link access is "Private / Read /
   Write" on the dashboard, "None / Read / Write" in the share popover, and
   the links themselves are "View" and "Edit". Use **Private / View / Edit**
   everywhere, matching the links.
2. **Every row shouts its access badge.** "Private" is the default, yet every
   private row carries a grey pill. Show a badge only for shared items ("View
   link", "Edit link"); no badge means private.
3. **Five always-visible icon buttons per row** (pin, copy view link, copy
   edit link, open, delete), at 55% opacity, plus the badge. Show them on
   hover and focus only, except a pin that is on. The pencil icon means both
   "edit link" (badge) and "copy edit link" (button).
4. **A badge inside a button inside the toolbar** (Share). Box in a box in a
   bar. The Share button should be an icon and a word, tinted when shared.
5. **One-sided borders everywhere on the item page:** `border-bottom` under
   the bar, `border-left` on the side pane and the drawer. The fallback page
   adds a `border-left` accent bar on blockquotes and a `border-top` above
   the files. Separate areas with surface colour instead.
6. **A second status dot and "rev 12"** at the top of the Data tab. The bar
   already shows the connection; the revision number is internal. Cut both.
7. **Nine font sizes and four weights** (11, 12, 12.5, 13, 14, 15, 16, 20,
   22 px; 550, 600, 650, bold). Two or three sizes and two weights do the job.
8. **Hard-coded colours outside the tokens:** `#fff` on danger buttons,
   avatars and error toasts; `rgba(201,138,23,.14)` twice for "warn soft";
   the segmented control's shadow; the dialog backdrop; the logo greens; the
   fallback page's whole palette. And dark mode is a second copy of every
   token in a media query, so it can't be forced or previewed.
9. **Colons as connectors and curly quotes in strings (U14, U19):** "Plain
   HTTP: the session…", "Pinned: kept until…", "No view link: sharing is
   off", "Rotate: make a new link…", `Delete “x”?`. Raw lowercase server
   messages reach toasts ("not connected", "connection closed", "this link
   has expired; open the item again").
10. **Boxes in boxes in the files drawer:** the drawer (a panel), a filled
    upload box, a list with filled hover rows, then a filled preview box. Make
    the upload a quiet row (icon + "Upload files"), and let the whole drawer be
    the drop target, which it already is.

## Copy

Proposed text is what the harness shows in every direction.

### Login (`pages/Login.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :36 heading | Gunk | keep | keep |
| :39 host pill | `location.host` | keep (anti-phishing, PLAN §4.3) | keep |
| :43 placeholder / label | Password | keep | keep |
| :52 button | Log in / Checking… | keep | keep |
| :27 error, wrong password | That's not it. | Wrong password. | U27 |
| :27 error, other | raw server message | keep, but see "Server messages" | |

### App shell (`App.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :19, :58 | Loading… | keep | keep |
| :65 banner | Session expired: log in again | Session expired. [Log in again] to save your edits. | U14, C4 (the reason to act is the unsaved edits, which is why the banner exists) |

### Dashboard (`pages/Dashboard.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :87 brand | Gunk | keep | keep |
| :91, :148 | New note | keep | keep |
| :93 icon button | Log out | keep | keep |
| :97 banner | Plain HTTP: the session cookie isn't Secure. Put a TLS proxy in front before real use. | This page is on plain HTTP, so the session cookie isn't Secure. Put a TLS proxy in front of Gunk. | U14; "before real use" is a permission slip (C3) |
| :105 search | Search | keep | keep |
| :112 tag select | All tags | keep | keep |
| :118–125 access filter | Any / Private / Read / Write | Any / Private / View / Edit | U11 |
| :129–135 lifecycle filter | All / Pinned / Expiring | keep | keep |
| :145 empty | No gunk yet. Make a note, or push something with the CLI. | keep | keep |
| :145 empty, filtered | Nothing matches. Try a looser filter. | Nothing matches. + a **Clear filters** button | C2: the advice is a permission slip; a button acts on it |
| :161 | Load more | keep | keep |
| :192 toast | No view link: sharing is off | This item isn't shared. | U14 (the buttons are disabled when unshared, so this only shows after a race) |
| :193 toast | View link copied / Edit link copied | keep | keep |
| :193 toast, copy failed | the bare URL | Couldn't copy. The link is {url} | C4: a bare URL in a toast reads like a bug |
| :216 dialog title | Delete “Title”? | Delete "Title"? | U19 |
| :217 dialog body | Its body, data and files are deleted for good, and its links stop working. | This deletes its body, data and files for good. Its links stop working. | U29, U28 |
| :218 | Delete | keep | keep |
| :225 toast | Deleted | keep | keep |
| :250 | 1 file / N files | keep | keep |
| :255 expiry title | Expires {date} | keep | keep |
| :265 | Pin / Unpin | keep | keep |
| :273 | Copy view link | keep | keep |
| :281 | Copy edit link | keep | keep |
| :286 | Open | Open page | U27: "Open" next to a row that already opens the item is ambiguous; this opens the rendered page in a new tab |
| :287 | Delete | keep | keep |
| `AccessBadge.tsx:4,10` | Private / Read / Write, titles "Read link", "Write link" | no badge when private; "View link" / "Edit link" | U11, C2 (private is the default) |

### Item page (`pages/ItemPage.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :103 back link | All items | keep | keep |
| :105 title while loading | … | keep | keep |
| :106 status dot titles | Live / Connecting… / Offline; retrying | Live / Connecting… / Offline, reconnecting… | U14-ish (semicolon as connector) |
| :123 details button | Pin, expiry and tags | Expiry and tags | C2: the pin is one of the expiry choices |
| :136 | Share | keep | keep |
| :147 | Files, aria "Files (3)" | keep (an e2e test reads it) | keep |
| :156 | History | keep | keep |
| :164 | Open app | keep | keep |
| :174, :177 tabs | Preview / Data | keep | keep |
| :187 drawer heading | Files / History | keep as the drawer's accessible name only; drop the visible `h2` | C2: the pressed toolbar button already says which drawer is open |
| :188 | Close | keep | keep |
| :206 upload status | Uploading 3 files… 40% | keep | keep |
| :90 document title | {title} · Gunk | keep | keep |

### Details popover (`item/DetailsPanel.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :30 row label | Keep | Keep | keep |
| :33 chip | Pinned | Forever | U11: next to 1h, 1d, 7d, 30d it is a duration; "pinned" stays the name on the dashboard |
| :44 hint, pinned | Pinned: kept until you delete it. | cut | C2: the selected "Forever" chip says it |
| :46 hint, expiring | Expires in 3d (12/3/2026, 10:00:00). | Expires in 3d, on Wed 3 Dec at 10:00. | U13 (no parentheses), U33 |
| :47 hint, neither | No expiry set. | Doesn't expire. | U27 |
| :50 | Tags | keep | keep |
| :53 placeholder | ideas, drafts | keep | keep |
| :61 | Clear expiry | keep | keep |

### Share popover (`item/SharePopover.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :34–36 | None / Read / Write | Private / View / Edit | U11 |
| :41 hint, private | Only you, logged in, can open this. | Only you can open it. | C2: "logged in" is implied |
| :43 hint, view | Anyone with the view link can read it. | Anyone with the link can view it. | U11 |
| :44 hint, edit | Anyone with the view link can read it; the edit link lets them change it. | The view link lets anyone view it. The edit link lets them edit it. | U11, U28 |
| :46–47 link labels | View / Edit | keep | keep |
| :59 copy button | Copy | Copy link | keep-ish |
| :61 toast | View link copied | keep | keep |
| :61 toast, failed | Couldn't copy; select it instead | Couldn't copy. Select the link and copy it. | U14 |
| :63 rotate title | Rotate: make a new link and stop the old one | New link. The old one stops working. | U14, U27 ("rotate" is jargon) |
| :19 toast after rotate | New view link; the old one stops working | New view link. The old one no longer works. | U14 |
| :19 toast, both | Both links rotated; the old ones stop working | cut | C1: the UI never rotates both; dead copy |

### Files drawer (`item/FilesDrawer.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :81 upload target | Drop files here, or pick some | Upload files | C2: the drawer is the drop target; the cursor and icon say "click" |
| :81 while uploading | Uploading 3… | Uploading 3 files… | U33 |
| :82 | aria "Upload files" | keep | keep |
| :85 empty | No files yet. An index.html turns this item into an app. | keep | keep (says what a blank state means and what to do) |
| :44 toast | {path}: {message} | Couldn't upload {path}: {message} | matches the editor's upload error |
| :49–50 toasts | Uploaded x / Uploaded 3 files / Uploaded 2 of 3 | keep | keep |
| :55 dialog | Delete media/x.png? | keep | keep |
| :97 | Open | Open file | U27 |
| :101 | Delete | keep | keep |
| :128 | Loading… | keep | keep |
| :129 | No preview for application/zip. | keep | keep |

### History drawer (`item/HistoryDrawer.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :24 dialog title | Restore the version from 3 hours ago? | keep | keep |
| :25 dialog body | The body and data go back to this snapshot. Open editors follow along, and the current state is kept in history. | The body and data go back to this snapshot. The current version stays in history. | C1 ("open editors follow along" answers a question nobody asked), U29 |
| :26, :47 | Restore | keep | keep |
| :31 toast | Restored | keep | keep |
| :37 | Loading… | keep | keep |
| :38 empty | No snapshots yet. They're taken as you work, at most every ten minutes. | No snapshots yet. Gunk takes one at most every ten minutes while you edit. | U29 |
| :51 | (empty body) | Empty | U13 (parentheses) |
| :45 actor | owner, token:codex, guest:3fa2 | Owner shown as "You"; tokens without the "token:" prefix | U33 (internal prefix) |

### Preview and data (`item/Preview.tsx`, `item/DataPanel.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| Preview.tsx:31 | Nothing to preview yet. | keep | keep |
| DataPanel.tsx:30 | The data is too large to show live here. Fetch it over the API. | Too large to show here. Read it with the CLI or the API. | U27 |
| DataPanel.tsx:35–36 head | status dot + "rev 12" | cut | C1 (the bar has the status; the revision is internal) |
| :42 root name | (root) | root | U13 |
| :77 | empty list / empty | keep | keep |
| :91 add button | + key / + item | keep | keep |
| :117, :132 | Edit / Delete titles | keep | keep |
| :172 placeholder | key | keep | keep |
| :175 placeholder | value, e.g. "hi", 3, {} | JSON or text | U33 ("e.g." and a symbol list to decode) |
| :182, :184 | Add / Cancel | keep | keep |

### Editor and uploads (`item/Editor.tsx`, `uploads.ts`, `media.ts`, `cursors.ts`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| Editor.tsx:91 placeholder | Write something… | keep | keep |
| Editor.tsx:96 aria | Body | keep | keep |
| uploads.ts:81 toast | x.mov is 120 MB; files can be up to 100 MB. | x.mov is 120 MB. The limit is 100 MB. | U14 |
| uploads.ts:137 toast | Couldn't upload x: {message} | keep (an e2e test reads it) | keep |
| media.ts:102 placeholder | `![Uploading x…]()` | keep | keep |
| cursors.ts:102 | Someone | keep | keep |

### Peers (`item/Peers.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| :48 | {name} (viewing) | {name}, viewing | U13 |
| :56 | {name} (you) | {name}, you | U13 |
| :52 aria | 3 here | keep | keep |

### Kit and missing page (`ui/kit.tsx`, `pages/Missing.tsx`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| kit.tsx:116 | Cancel | keep | keep |
| Missing.tsx:7 | This item is gone / This page is gone | keep | keep |
| Missing.tsx:8 | Or it never existed. Either way, it's not here. | It was deleted, it expired, or the link is wrong. | U32 (rhetorical fragment), U27 |
| Missing.tsx:11 | Back to the dashboard | All items | U11: the back button calls it that |

### Client-side error messages (`lib/*`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| api.ts:130 | The upload failed: network error | Upload failed. Check your connection. | U14 |
| jsonws.ts:64 | not connected | Not connected. Try again in a moment. | U33 |
| jsonws.ts:121 | connection closed | Connection lost. Try again. | U33 |
| cap.ts:57 | The item is gone. | keep (never shown: the page switches to Missing) | keep |

### Server-rendered pages (`packages/server`)

| Where | Current | Proposed | Rule |
|---|---|---|---|
| artifact.ts:117 fallback title | {title} / Untitled | keep | keep |
| artifact.ts:103 | Files (section heading) | keep | keep |
| markdown.ts:70 | This body is too large to preview here (over 512 KB). | This note is over 512 KB, too large to show here. | U13 |
| artifact.ts:75 JSON error | this link has expired; open the item again | This link expired. Open the item again from Gunk. | U14, sentence case |
| artifact.ts:76, :81, :41, :61 | not found / no such file | Not found. | sentence case |
| artifact.ts:39 | method not allowed | keep (API clients only) | keep |

The API's error messages are lowercase fragments throughout (`shared` and
`server`), and the web UI puts them straight into toasts. Two options: sentence
case at the source (touches the frozen error contract's messages, not its
codes), or a small `humanize()` in `toastError` that capitalizes and adds a
full stop. The second is local to `packages/web`.

## Visual

Tokens today: `--font --mono --bg --surface --sunk --text --muted --border
--hover --accent --accent-text --accent-soft --danger --danger-soft --ok
--warn --code --selection --radius --shadow`. Missing: a type scale, a second
radius, `--warn-soft`, `--on-accent` for white-on-colour, the logo greens.

### All screens

- **Fonts:** one family (system UI) and mono. Fine.
- **Sizes:** 11, 12, 12.5, 13, 14, 15, 16, 20, 22 px. Propose three: 13
  (meta, labels), 14 or 15 (body, controls), 20 (page titles).
- **Weights:** 550, 600, 650 and bold. Propose two: 400 and 600.
- **Radii:** 4, 6, 8, 12, 14 and 999. Propose `--radius` and `--radius-lg`,
  plus 999 for pills.
- **Dark mode** is a full second copy of the tokens in
  `@media (prefers-color-scheme: dark)`, and the logo has its own. It can't be
  forced or previewed. Use `light-dark()` in one token block and set
  `color-scheme` on `:root` (the harness forces it with `data-scheme`).
- **Accent:** blue, with a green logo. The brand mark and the accent
  disagree. Every direction below moves the accent to gunk green or a neutral.

### Login

- Logo, heading "Gunk", host pill, input, button. Good, no boxes.
- The host pill (filled, mono, 13 px) is a box, but it carries the
  anti-phishing host and should stay visible. Fine as plain mono text.
- Inputs and the button grow to 38 px here, 32 px elsewhere. Pick one.

### Dashboard

- **Filter bar:** search, a tag select and two segmented controls, four
  controls of three different shapes in one row. The segmented controls are
  filled boxes holding raised boxes. Make them text tabs or a quiet pill row.
- **Rows:** see top findings 2 and 3. Tags are accent-coloured links in every
  row, which competes with the titles; make them muted until hover.
- **Pin:** pinned rows show a tinted icon button; fine, but it's the only
  state that tints, so a pinned row reads as "selected".
- **Expiry** uses `--warn` amber, the only warm colour on the page. Good
  signal, keep.
- **Empty state:** logo, sentence, button. Good.
- **HTTP banner** is a filled amber box with a hard-coded colour.

### Item page

- **Bar:** `border-bottom` (one-sided). Back, title, status dot, peers, then
  up to six controls. The details button swaps its icon between pin, hourglass
  and sliders; the sliders icon reads as "settings".
- **Share button** holds an `AccessBadge` pill (box in box).
- **Panes:** editor on `--surface`, side pane on `--bg` with `border-left`
  (one-sided). The surface difference already separates them; drop the border.
- **Tabs:** Preview and Data as filled pills. Fine.
- **Editor** (shadow root): 15 px, line height 1.65, 72ch column. Its
  heading sizes (1.3em, 1.15em) and weight (650) differ from the preview's
  (1.6em, 1.3em, 600), so the same heading looks different side by side.
  Its font is `--font`, so a direction can't give the document its own face
  without a token; add `--doc-font` and `--doc-size`.
- **Peers:** avatars with a 2px `--bg` ring, overlapping. Avatar text is
  `#fff` on every palette colour, which fails contrast on amber (`tc1`).
- **Upload status:** fine.

### Preview

- `.prose` blockquote is a filled box with muted text. Good (no bar). Tables
  use full borders. Fine.
- Code blocks and inline code use `--sunk`. Fine.

### Data tab

- Head row with a second status dot and "rev N" (top finding 6).
- Value colours reuse `--code`, `--accent`, `--ok`. Fine.
- `▸` caret is a text glyph next to SVG icons elsewhere. Minor.

### Files drawer

- Boxes in boxes (top finding 10).
- Drawer has a visible `h2` and a close button; the toolbar button is
  already pressed (C2). One-sided `border-left`.
- The iframe preview has `border` and a hard-coded `#fff` background.

### History drawer

- Each entry: time, actor, a bordered Restore button, a 3-line preview. A
  bordered button on every row is noise; show it on hover and focus.
- Actor shows raw ids ("owner", "token:codex").

### Share and details popovers

- Popover: 1px border **and** a large shadow **and** 12 px radius. One of
  border or shadow is enough; keep the shadow in light, the border in dark.
- Share: segmented control, hint, then per link a label, a filled input and
  two bordered icon buttons. Make copy a ghost icon, rotate a ghost icon.
- Details: "Keep" chips are bordered pills, a different shape from the
  segmented control used for the same kind of choice in Share. Use one.

### Dialogs and toasts

- Dialog: border, shadow, 14 px radius (a third radius). Backdrop colour
  hard-coded.
- Toasts: inverted pills. Nice, and a bit of whimsy. Error toast text `#fff`
  hard-coded.

### Banners

- Two different `.banner` rules in `styles.css` (the HTTP one in flow, the
  session one fixed with border and shadow). The second overrides parts of the
  first. Split them into `.banner` and `.banner-float`, or one rule.

### Missing page

- Logo, heading, sentence, link. Good. The 48 px logo is a nice moment; it
  could wobble.

### Server fallback page (`artifact.ts`)

- Its own inline palette (`#222`, `#fff`, `#161616`, `#ddd`, `#8ab4f8`), so it
  matches none of the UI.
- `blockquote { border-left: 3px … }`: an accent bar.
- `.files { border-top … }`: a one-sided border.
- It could share the chosen look's tokens once one is picked.
