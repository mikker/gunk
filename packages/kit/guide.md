# Building a Gunk app's UI

Use this when you build an HTML app for Gunk and weren't told how it should look. Link Gunk's kit and write plain
semantic HTML; add one of a dozen classes where HTML has no element for the thing. The app then looks like Gunk:
quiet, monochrome, light and dark with the system, sized for phones.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>Groceries</title>
  <link rel="stylesheet" href="/_kit.css">
  <script src="/_sdk.js"></script>
</head>
<body>
  <header class="toolbar"><h1>Groceries</h1><button class="primary">Add</button></header>
  <main>…</main>
</body>
</html>
```

`/_kit.css` is root-relative, like `/_sdk.js`; everything else in the app stays relative (`./app.js`).

## Principles

- Content first. No hero, no logo, no intro paragraph saying what the app is: its title and the content.
- Quiet and monochrome. Hierarchy from size, weight and space, not colour or decoration. At most one accent colour.
- One `.primary` button per view, for the main action. Everything else is a plain button or `.ghost`.
- No boxes inside boxes: a `.card` never holds a `.card`. Most things need no box at all.
- Spacing comes from the kit's rhythm: `--space-1` … `--space-6` (4, 8, 12, 16, 24, 32 px). Don't invent margins.
- Phones first: everything works by touch, nothing needs hover. Controls grow to 40px and text to 16px on phones.
- Copy is short. Labels say what a thing is; hints only where the user can't act without them.

## Plain HTML (no classes)

Styled as they are: `body`, `main` (centred, 720px, padded for safe areas), `h1`–`h6`, `p`, `a`, `small` (muted
small text), `strong`, `code`, `pre`, `kbd`, `mark`, `blockquote`, `hr`, `ul`, `ol`, `dl`, `table` (put a wide one in
a `<figure>` so it scrolls), `img`, `button`, `input`, `select`, `textarea`, checkbox and radio, `form`, `fieldset`
and `legend`, `details` and `summary`, `dialog`, `progress`, `meter`, `output`.

```html
<form>
  <label>Name <input name="name" required></label>
  <label>Email <input type="email" aria-invalid="true"><small>That doesn't look like an email.</small></label>
  <label>Plan <select><option>Free</option><option>Team</option></select></label>
  <label><input type="checkbox" checked> Send me the weekly digest</label>
  <fieldset><legend>Size</legend>
    <label><input type="radio" name="size"> Small</label>
    <label><input type="radio" name="size"> Large</label>
  </fieldset>
  <button class="primary">Save</button>
</form>
```

- A label wraps its field: text above, `<small>` hint below. `aria-invalid="true"` turns field and hint red.
- `form` and `fieldset` lay their children out in a column with even gaps.
- `aria-busy="true"` on a button or any box shows a spinner. `disabled` dims.
- A toggle button shows it's on with `aria-pressed="true"`; a button that opens a menu (`aria-haspopup`) looks
  pressed while `aria-expanded="true"`.
- `<dialog>`: open with `showModal()`; put its buttons in a last `<form method="dialog" class="row">` (they sit at the end).
- `<progress value="0.4">`; without `value` it shimmers (indeterminate).

## Classes

| Class | On | What |
|---|---|---|
| `toolbar` | `header` | Sticky top bar, first in `body`. Its `h1` takes the room; buttons go after it. |
| `wide` | `body` | Page width 1120px instead of 720px (dashboards, tables). |
| `stack` | any | Children in a column, `--space-3` apart. |
| `row` | any | Children in a line, centred, wrapping, `--space-2` apart. Fields in it stretch. |
| `grid` | any | Equal tiles, at least 220px wide (`style="--min: 160px"`). |
| `spacer` | empty `span` | In a row or toolbar: pushes what follows to the end. |
| `card` | `div`, `a` | Bordered surface for one group. |
| `list` | `ul`, `ol` | Rows with a rule between; text grows, buttons and badges keep their size. |
| `tabs` | `div`, `nav` | Segmented control: buttons with `aria-pressed` (or `role="radio"` and `aria-checked`), links with `aria-current`, or radios in labels. `icon` buttons stay square. |
| `badge` | `span` | Small pill: a count, a status. |
| `primary` | button, `.badge` | The main action / a highlighted badge. |
| `danger` | button, `.badge`, `.toast`, text | Destructive, or an error. |
| `ghost` | button | No fill, for secondary actions. `ghost danger`: red text. |
| `icon` | button | Square. Give it `aria-label`; the icon is an inline `<svg>` or one character (`×`, `+`, `⋯`). |
| `button` | `a` | A link that looks like a button. |
| `switch` | checkbox | An on/off toggle. |
| `muted` | text | Secondary text colour. |
| `empty` | `div` | Centred empty state: a heading, one line, maybe a button. |
| `toast` | `div` | Short note fixed at the bottom. Toggle `hidden`; hide it after ~3 s. |

`--gap` changes the gap of a `stack`, `row` or `grid`: `<div class="stack" style="--gap: var(--space-1)">`.
There are no utility classes beyond these; for anything else write a few lines of CSS with the tokens below.

```html
<ul class="list">
  <li><label><input type="checkbox"> Oat milk</label><button class="ghost icon" aria-label="Delete">×</button></li>
  <li><a href="#t2">Sourdough</a><span class="badge">2</span></li>
</ul>
<div class="tabs">
  <button aria-pressed="true">All</button><button aria-pressed="false">Open</button>
</div>
<label><input type="checkbox" class="switch"> Notifications</label>
<div class="empty"><h2>No todos yet</h2><p>Add one above and it shows up here.</p></div>
<div class="toast" role="status" hidden>Deleted <button>Undo</button></div>
```

## Tokens

Custom properties on `:root`; use them in your own CSS (`gap: var(--space-4)`), never raw colours.
Colour: `--bg`, `--text`, `--muted`, `--faint`, `--border`, `--hover` (quiet fill), `--sunk`, `--card`, `--field`,
`--accent`, `--accent-fill`, `--accent-text`, `--danger`. Type: `--font`, `--mono`, `--text-sm` (13), `--text-md`
(14), `--text-lg` (17), `--text-xl` (24). Shape: `--radius` (6), `--radius-lg` (8), `--control` (30, 40 on phones).
Space: `--space-1` … `--space-6`. Page: `--page`.

One accent, if the app has a reason for colour (a brand, a game): `<html data-accent="blue">` (or `violet`, `pink`,
`orange`, `amber`, `green`, `teal`), tuned for light and dark. It colours links, focus, the `primary` button,
checked controls and bars; nothing else. A colour of your own: set `--accent` (text), `--accent-fill` and
`--accent-text` on `:root`.

Force a scheme with `<html data-scheme="dark">` (or `light`). Colours you add yourself: `light-dark(#light, #dark)`.

## Patterns

- **List app** (todos, a shopping list): `toolbar` with the title and a count `badge`; an add `form class="row"`
  (input + `primary` button); `tabs` to filter; a `list`; an `empty` state when it's empty; a `toast` with Undo
  after a delete.
- **Form** (settings, a sign-up): `main` > `h1` > `form` of labels; one `primary` button; destructive actions
  last, as `danger`, behind a `dialog` that names what is lost.
- **Dashboard**: `body class="wide"`; `toolbar` with `tabs` for the period; a `grid` of `card`s, each a `small`
  label and an `h2` number; then an `h2` and a `table` in a `figure`. Charts are inline `<svg>` in the kit's
  colours, not a palette of your own: series in `--accent-fill`, a second one (last week, a target) in `--faint`,
  gridlines `--border`, labels `--muted`.
- **Poll / vote**: `h1` question, one line of `muted` context, a `fieldset` of radios, a `primary` button; results
  as rows of name, count in `small`, and a `progress`.
- **Game**: a `toolbar` with the score (`output`) and a ghost restart button; the board in `main`, sized with CSS
  grid or a `canvas` (`width: 100%`); the kit's colours for pieces (`--text`, `--muted`, `--accent-fill`); state
  in a `toast`, not an `alert()`.

## Do and don't

- Do show the live state of `gunk.data` writes: `aria-busy` on the button while saving, a `toast` when one fails.
- Do keep tap targets at `--control` height or more; put actions in view, not behind hover.
- Do use `<button>` for actions and `<a>` for navigation.
- Don't add web fonts, icon fonts, CSS frameworks or CDN links: artifacts can't load them, and the kit is enough.
- Don't use emoji as decoration, gradients, drop shadows on cards, or coloured section backgrounds.
- Don't put a heading in small caps above a heading ("eyebrows"), and don't repeat the title in the body.
- Don't use one-sided borders or coloured edge bars to mark state: use `aria-pressed`, `.badge` or `--hover`.
- Don't set `font-size` or colours on elements the kit already styles; change a token instead.
- Don't take colours, fonts or a layout from another skill or library: map them onto the kit's tokens.
