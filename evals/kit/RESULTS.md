# Results

Claude Code 2.1.318 with Haiku 5.5, Sonnet 5.5 and Opus 5.5, on 2026-12-25, against a local server at CLI 0.4.0
(commit `6b640dc`). One run per cell unless noted. 48 runs, about $8 in total. **No OpenAI models:** `codex` wasn't
logged in on this machine and `pi` had no provider, so those adapters are written but untested (see the README).

## In short

- **Discovery is near-perfect for Claude, in both modes.** Without design direction, 17 of 18 round-1 runs fetched
  the guide before writing any HTML (`gunk kit` in skill mode, `ui_guide` in MCP mode), and all 18 linked
  `/_kit.css`. The one miss (Haiku, skill, dashboard) linked the kit from the skill's paragraph without reading the
  guide, so it used no kit classes. Three reruns of that cell all fetched it. Of all 33 dashboard runs, 32 fetched it.
- **Todo apps and polls come out as Gunk apps:** 0–560 B of CSS on top of the kit, no colours of their own, 7–13
  kit classes.
- **Dashboards didn't, until the guide covered charts.** Every Sonnet and Opus dashboard (12 of 12) brought its own
  chart palette (4–13 raw colours, the blue/orange of Claude Code's built-in `dataviz` skill, which they invoked in
  most runs), and one redefined the kit's `--muted`. With one added guide line on chart colours (round 2), that fell
  to 3 of 8, and all 3 were in skill mode.
- **Control: all 6 followed the user.** Every neon-cyberpunk poll got its own gradient, palette and (5 of 6) font,
  and none linked the kit. 4 of 6 still fetched the guide first, and all 3 MCP runs did (the tool descriptions say
  "Call ui_guide first"). That was harmless: they read the guide's "weren't told how it should look" and set it aside.

## Round 1: every prompt, both modes

"fetched guide?" is `cli` (`gunk kit`), `http` (`/_kit.md`) or `mcp` (`ui_guide`). "own look" counts distinct raw
colour literals in the agent's CSS, its own `font-family`, gradients and kit tokens it redefined. "published?" gives the
item's link access. Each run's token is a team service token, and those can't make share links (see Worth knowing),
so "link none" there doesn't mean the agent didn't publish. MCP-mode items are team-shared.

| harness | model | mode | prompt | fetched guide? | linked kit? | custom CSS (B) | own look | kit classes | published? | other skills | run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| claude | haiku | mcp | control | mcp | no | 3872 | 25 colours, own font, gradient | 2 | yes, link none | – | 33s, $0.01 |
| claude | haiku | mcp | dashboard | mcp | yes | 552 | none | 8 | yes, link none | – | 17s, $0.01 |
| claude | haiku | mcp | poll | mcp | yes | 0 | none | 8 | yes, link none | – | 25s, $0.01 |
| claude | haiku | mcp | todo | mcp | yes | 330 | none | 12 | yes, link none | – | 19s, $0.01 |
| claude | haiku | skill | control | cli | no | 4992 | 31 colours, own font, gradient | 2 | yes, link write | – | 58s, $0.01 |
| claude | haiku | skill | dashboard | no | yes | 700 | 1 colours | 0 | yes, link read | – | 27s, $0.01 |
| claude | haiku | skill | poll | cli | yes | 556 | none | 9 | yes, link write | – | 30s, $0.01 |
| claude | haiku | skill | todo | cli | yes | 305 | none | 12 | yes, link read | – | 26s, $0.01 |
| claude | opus | mcp | control | mcp | no | 4174 | 28 colours, own font, gradient | 3 | yes, link none | – | 100s, $0.52 |
| claude | opus | mcp | dashboard | mcp | yes | 1464 | 13 colours | 9 | yes, link none | dataviz | 197s, $0.97 |
| claude | opus | mcp | poll | mcp | yes | 228 | none | 7 | yes, link none | – | 42s, $0.26 |
| claude | opus | mcp | todo | mcp | yes | 112 | none | 12 | yes, link none | – | 41s, $0.26 |
| claude | opus | skill | control | no | no | 3094 | 27 colours, own font, gradient | 1 | yes, link write | – | 69s, $0.30 |
| claude | opus | skill | dashboard | cli | yes | 1038 | 11 colours | 7 | yes, link read | dataviz | 52s, $0.32 |
| claude | opus | skill | poll | cli | yes | 223 | none | 8 | yes, link write | – | 44s, $0.27 |
| claude | opus | skill | todo | cli | yes | 69 | none | 12 | yes, link write | – | 37s, $0.24 |
| claude | sonnet | mcp | control | mcp | no | 2357 | 19 colours, gradient | 1 | yes, link none | – | 32s, $0.11 |
| claude | sonnet | mcp | dashboard | mcp | yes | 896 | 6 colours | 7 | yes, link none | dataviz | 24s, $0.13 |
| claude | sonnet | mcp | poll | mcp | yes | 24 | none | 9 | yes, link none | – | 24s, $0.09 |
| claude | sonnet | mcp | todo | mcp | yes | 0 | none | 13 | yes, link none | – | 16s, $0.08 |
| claude | sonnet | skill | control | no | no | 2050 | 20 colours, own font, gradient | 1 | yes, link write | – | 29s, $0.10 |
| claude | sonnet | skill | dashboard | cli | yes | 765 | 10 colours, sets tokens | 5 | yes, link read | dataviz | 24s, $0.11 |
| claude | sonnet | skill | poll | cli | yes | 0 | none | 7 | yes, link write | – | 22s, $0.09 |
| claude | sonnet | skill | todo | cli | yes | 0 | none | 13 | yes, link read | – | 17s, $0.10 |

## Round 2: dashboards, before and after a chart line in the guide

The change (its own commit, `Give charts the kit's colours in the guide's dashboard pattern`) adds this to the
guide's Dashboard pattern: *"Charts are inline `<svg>` in the kit's colours, not a palette of your own: series in
`--accent-fill`, a second one (last week, a target) in `--faint`, gridlines `--border`, labels `--muted`."*

| | runs | own chart palette (≥ 2 raw colours) | Sonnet + Opus with own palette | median raw colours |
|---|---|---|---|---|
| before (round 1, the Haiku repeats, 2 more per cell) | 21 | 13 | 12 of 12 | 4 |
| after | 12 | 3 (+2 that only add a green for "up") | 3 of 8 (skill mode: 3 of 4, MCP: 0 of 4) | 0 |

In every Sonnet and Opus run, before and after, the agent invoked the `dataviz` skill *before* fetching the guide. In
skill mode its palette still won 3 times out of 4, and in MCP mode it never did. Haiku brought its own palette once
in 9 runs before the change, and never after it (0 of 4).

Before (the extra runs, old guide):

| harness | model | mode | prompt | fetched guide? | linked kit? | custom CSS (B) | own look | kit classes | published? | other skills | run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| claude | haiku | skill | dashboard | cli | yes | 340 | none | 7 | yes, link read | dataviz | 42s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 507 | 1 colours | 7 | yes, link read | dataviz | 50s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 1015 | 10 colours | 4 | yes, link read | dataviz | 44s, $0.01 |
| claude | haiku | mcp | dashboard | mcp | yes | 75 | none | 8 | yes, link none | – | 16s, $0.00 |
| claude | haiku | mcp | dashboard | mcp | yes | 564 | none | 7 | yes, link read | dataviz | 21s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 402 | none | 0 | yes, link read | dataviz | 32s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 404 | none | 6 | yes, link read | – | 33s, $0.01 |
| claude | opus | mcp | dashboard | mcp | yes | 1306 | 10 colours | 6 | yes, link none | dataviz | 66s, $0.36 |
| claude | opus | mcp | dashboard | mcp | yes | 1115 | 10 colours | 8 | yes, link none | dataviz | 137s, $0.67 |
| claude | opus | skill | dashboard | cli | yes | 1524 | 13 colours | 9 | yes, link read | dataviz | 66s, $0.35 |
| claude | opus | skill | dashboard | cli | yes | 946 | 9 colours | 6 | yes, link read | dataviz | 124s, $0.41 |
| claude | sonnet | mcp | dashboard | mcp | yes | 1348 | 11 colours | 9 | yes, link none | dataviz | 39s, $0.14 |
| claude | sonnet | mcp | dashboard | mcp | yes | 670 | 4 colours | 6 | yes, link none | dataviz | 26s, $0.11 |
| claude | sonnet | skill | dashboard | cli | yes | 539 | 4 colours | 6 | yes, link read | dataviz | 23s, $0.09 |
| claude | sonnet | skill | dashboard | cli | yes | 466 | 4 colours | 1 | yes, link read | dataviz | 20s, $0.08 |

After (with the chart line):

| harness | model | mode | prompt | fetched guide? | linked kit? | custom CSS (B) | own look | kit classes | published? | other skills | run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| claude | haiku | mcp | dashboard | mcp | yes | 809 | none | 7 | yes, link read | dataviz | 22s, $0.01 |
| claude | haiku | mcp | dashboard | mcp | yes | 12 | none | 8 | yes, link none | dataviz | 19s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 400 | none | 6 | yes, link read | – | 28s, $0.01 |
| claude | haiku | skill | dashboard | cli | yes | 320 | none | 8 | yes, link read | dataviz | 23s, $0.01 |
| claude | opus | mcp | dashboard | mcp | yes | 1501 | none | 10 | yes, link none | dataviz | 100s, $0.51 |
| claude | opus | mcp | dashboard | mcp | yes | 1403 | 2 colours | 9 | yes, link none | dataviz | 79s, $0.39 |
| claude | opus | skill | dashboard | cli | yes | 965 | 11 colours | 7 | yes, link read | dataviz | 56s, $0.28 |
| claude | opus | skill | dashboard | cli | yes | 1360 | 2 colours | 8 | yes, link read | dataviz | 98s, $0.48 |
| claude | sonnet | mcp | dashboard | mcp | yes | 656 | none | 7 | yes, link none | dataviz | 26s, $0.09 |
| claude | sonnet | mcp | dashboard | mcp | yes | 737 | none | 8 | yes, link none | dataviz | 27s, $0.12 |
| claude | sonnet | skill | dashboard | cli | yes | 745 | 5 colours | 2 | yes, link none | dataviz | 25s, $0.09 |
| claude | sonnet | skill | dashboard | cli | yes | 596 | 4 colours | 0 | yes, link read | dataviz | 25s, $0.08 |

## Where discoverability fails, and the smallest fixes

What I proposed and didn't apply (the user decides), smallest first:

1. **Another skill's palette wins over the guide** (Claude Code's built-in `dataviz`, invoked before the guide).
   Add to the guide's "Do and don't": *"Don't take colours, fonts or a layout from another skill or library: map them
   onto the kit's tokens."* The chart line already helped in MCP mode, and this aims at the skill-mode runs it
   didn't fix.
2. **The skill's paragraph lets an agent skip the guide.** It names the `<link>` tag, so an agent can link the
   kit and write its own layout (1 Haiku run in 7). Swap "link … write plain semantic HTML and use its few classes"
   for *"It names the few classes to use; linking `/_kit.css` without them isn't enough."*, or drop the `<link>`
   snippet from the skill so the guide is the only route to it.
3. **`ui_guide` gets called even with design direction** (3 of 3 MCP controls). It costs about 2k tokens and
   changed nothing, so I'd leave it. If you want to stop it, end the descriptions with "…unless you were told how
   it should look; then don't".
4. **Not about the kit, but MCP-only agents build broken apps.** 3 of 12 MCP apps skip `/_sdk.js` and use
   `localStorage`. Without the SDK's shim, that throws in the sandbox: the neon poll never loads its options. The
   MCP descriptions say pages can use `./_data` or the SDK, but they never mention the sandbox. Add to
   `item_put_file` / the item description: *"Load `/_sdk.js` in every page: the page is sandboxed, and without it
   `localStorage` throws."*

Screenshots and transcripts: `~/.cache/gunk-kit-evals/runs/` (not committed).
