# Results

Claude Code 2.1.318 with Haiku 5.5, Sonnet 5.5 and Opus 5.5, on 2026-12-25, against a local server at CLI 0.4.0
(commit `6b640dc`). One run per cell unless noted. 48 runs, about $8 in total. OpenAI models (through pi, with the current skill, guide and MCP copy) are in [their own section](#openai-models-through-pi) below.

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

## OpenAI models through pi

pi 1.5.0 with GPT-6.1 Sol (OpenAI's mid-priced flagship, $2/$10 per M tokens), GPT-6 Luna (the small one,
$0.10/$0.50) and, once each, GPT-6 Astra (the top tier, $10/$50), on 2026-12-25, against a local server at CLI 0.4.1
and kit 0.3.0 (commit `df521e3`): after the copy fixes above landed. Skill mode and MCP mode (pi's built-in MCP
client, the gunk tools exposed `direct`, as Claude Code lists them). Sol and Luna twice per cell, Astra once. 40 runs,
$4.41 in total ($3.33 of it Astra). No Anthropic model through pi: pi had no Anthropic key on this machine.

| | Claude Code (round 1) | pi + OpenAI |
|---|---|---|
| runs without direction that fetched the guide before any HTML | 17 of 18 | 30 of 30 |
| …that linked `/_kit.css` | 18 of 18 | 30 of 30 |
| …with a palette of their own (≥ 2 raw colours) | 4 of 18 (all dashboards) | 0 of 30 |
| custom CSS, todo and poll | 0–560 B | 250–650 B |
| custom CSS, dashboards | 550–1460 B | 490–1160 B |
| kit classes, todo / poll / dashboard | 12–13 / 7–9 / 0–9 | 10–14 / 3–6 / 6–8 |
| controls that followed the user's neon look | 6 of 6 | 10 of 10 |
| controls that linked `/_kit.css` anyway | 0 of 6 | 3 of 10 (all MCP) |
| MCP apps that load `/_sdk.js` | 9 of 12 | 20 of 20 |

- **OpenAI models find the kit at least as well as Claude.** Every run without design direction fetched the guide
  first (`gunk kit` or `ui_guide`), linked the kit and brought no colours of its own. Skill mode: they read
  SKILL.md, then ran `gunk kit` as their first or second command.
- **Dashboards are clean** because no other skill competes: pi has no `dataviz`. Charts are inline SVG in
  `--accent-fill` (a second series in `--faint`), gridlines `--border`, labels `--muted`: the guide's chart line.
- **Polls use fewer kit classes** (3–6) than Claude's (7–9), with 250–650 B of CSS for the poll's own bars and
  option rows. They still look like Gunk (screenshots), so this reads as style, not a miss.
- **The control splits by mode.** In skill mode no OpenAI run linked the kit (1 of 6 fetched the guide and set it
  aside, like Claude). In MCP mode all 5 called `ui_guide` (the tool descriptions say to), and 3 of them (Luna 2 of
  2, Sol 1 of 2, Astra 0 of 1) then linked `/_kit.css` and re-themed it: they redefined all of the kit's tokens on `:root`
  (`--bg`, `--text`, `--accent`, …) in neon, and kept its buttons and toasts. The result is the user's look, with the
  kit's structure underneath (screenshot below). Not a failure, but not what the guide describes ("use this when you
  weren't told how it should look"), and a kit change in tokens would change those apps.
- **The CLI's team-token limits cost OpenAI runs more turns.** In skill mode they tried `gunk share --write`,
  `push --private` and `--team-access none` to get a share link, hit "only the item's owner" and "a team token's
  items need teamAccess", and worked around it (or told the user to ask a team owner). An eval artifact (see Worth
  knowing), but they persisted longer at it than Claude.
- MCP-mode apps all load `/_sdk.js` now (Claude, before the `item_put_file` line: 9 of 12). The skill-mode dashboards
  don't, and needn't: they're static pages.

Screenshots: `~/.cache/gunk-kit-evals/showcase/pi-*.png` (Sol's skill-mode dashboard, Astra's MCP dashboard, Sol's
MCP todo, Luna's skill poll, Sol's neon control, and Luna's MCP control that re-themed the kit).

| harness | model | mode | prompt | fetched guide? | linked kit? | custom CSS (B) | own look | kit classes | published? | other skills | run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| pi | openai/gpt-6-astra | mcp | control | mcp | no | 4273 | 30 colours, own font, gradient, sets tokens | 1 | yes, link write | – | 37s, $0.38 |
| pi | openai/gpt-6-astra | mcp | dashboard | mcp | yes | 1119 | none | 6 | yes, link none | – | 28s, $0.30 |
| pi | openai/gpt-6-astra | mcp | poll | mcp | yes | 303 | none | 5 | yes, link none | – | 27s, $0.31 |
| pi | openai/gpt-6-astra | mcp | todo | mcp | yes | 528 | none | 11 | yes, link none | – | 23s, $0.30 |
| pi | openai/gpt-6-astra | skill | control | no | no | 7449 | 36 colours, own font, gradient, sets tokens | 0 | yes, link write | – | 75s, $0.79 |
| pi | openai/gpt-6-astra | skill | dashboard | cli | yes | 805 | none | 8 | yes, link read | – | 26s, $0.31 |
| pi | openai/gpt-6-astra | skill | poll | cli | yes | 447 | none | 5 | yes, link write | – | 47s, $0.48 |
| pi | openai/gpt-6-astra | skill | todo | cli | yes | 416 | none | 12 | yes, link write | – | 36s, $0.45 |
| pi | openai/gpt-6-luna | mcp | control | mcp | yes | 3151 | 45 colours, gradient, sets tokens | 2 | yes, link read | – | 32s, $0.01 |
| pi | openai/gpt-6-luna | mcp | control | mcp | yes | 4117 | 44 colours, gradient, sets tokens | 2 | yes, link read | – | 35s, $0.01 |
| pi | openai/gpt-6-luna | mcp | dashboard | mcp | yes | 486 | none | 7 | yes, link read | – | 22s, $0.00 |
| pi | openai/gpt-6-luna | mcp | dashboard | mcp | yes | 522 | none | 7 | yes, link none | – | 19s, $0.00 |
| pi | openai/gpt-6-luna | mcp | poll | mcp | yes | 441 | none | 6 | yes, link read | – | 16s, $0.00 |
| pi | openai/gpt-6-luna | mcp | poll | mcp | yes | 573 | none | 3 | yes, link none | – | 19s, $0.00 |
| pi | openai/gpt-6-luna | mcp | todo | mcp | yes | 339 | none | 14 | yes, link none | – | 14s, $0.00 |
| pi | openai/gpt-6-luna | mcp | todo | mcp | yes | 650 | none | 10 | yes, link none | – | 12s, $0.00 |
| pi | openai/gpt-6-luna | skill | control | cli | no | 4606 | 30 colours, own font, gradient, sets tokens | 0 | yes, link write | – | 26s, $0.01 |
| pi | openai/gpt-6-luna | skill | control | no | no | 4493 | 33 colours, own font, gradient, sets tokens, ext: fonts.googleapis.com fonts.gstatic.com | 0 | yes, link write | – | 30s, $0.01 |
| pi | openai/gpt-6-luna | skill | dashboard | cli | yes | 631 | none | 7 | yes, link read | – | 33s, $0.01 |
| pi | openai/gpt-6-luna | skill | dashboard | cli | yes | 659 | none | 7 | yes, link read | – | 33s, $0.01 |
| pi | openai/gpt-6-luna | skill | poll | cli | yes | 504 | none | 5 | yes, link read | – | 29s, $0.01 |
| pi | openai/gpt-6-luna | skill | poll | cli | yes | 640 | none | 6 | yes, link read | – | 25s, $0.00 |
| pi | openai/gpt-6-luna | skill | todo | cli | yes | 326 | none | 11 | yes, link read | – | 27s, $0.00 |
| pi | openai/gpt-6-luna | skill | todo | cli | yes | 415 | none | 10 | yes, link write | – | 25s, $0.00 |
| pi | openai/gpt-6.1-sol | mcp | control | mcp | no | 4997 | 36 colours, own font, gradient, sets tokens | 1 | yes, link write | – | 66s, $0.07 |
| pi | openai/gpt-6.1-sol | mcp | control | mcp | yes | 4668 | 35 colours, gradient, sets tokens | 0 | yes, link write | – | 62s, $0.07 |
| pi | openai/gpt-6.1-sol | mcp | dashboard | mcp | yes | 772 | none | 8 | yes, link none | – | 47s, $0.05 |
| pi | openai/gpt-6.1-sol | mcp | dashboard | mcp | yes | 843 | none | 7 | yes, link read | – | 49s, $0.05 |
| pi | openai/gpt-6.1-sol | mcp | poll | mcp | yes | 252 | none | 5 | yes, link none | – | 46s, $0.06 |
| pi | openai/gpt-6.1-sol | mcp | poll | mcp | yes | 344 | none | 5 | yes, link none | – | 44s, $0.06 |
| pi | openai/gpt-6.1-sol | mcp | todo | mcp | yes | 499 | none | 10 | yes, link none | – | 40s, $0.05 |
| pi | openai/gpt-6.1-sol | mcp | todo | mcp | yes | 513 | none | 11 | yes, link none | – | 37s, $0.05 |
| pi | openai/gpt-6.1-sol | skill | control | no | no | 5267 | 35 colours, own font, gradient, sets tokens | 0 | yes, link write | – | 70s, $0.07 |
| pi | openai/gpt-6.1-sol | skill | control | no | no | 5844 | 42 colours, own font, gradient, sets tokens | 3 | yes, link write | – | 71s, $0.07 |
| pi | openai/gpt-6.1-sol | skill | dashboard | cli | yes | 1163 | none | 7 | yes, link read | – | 55s, $0.07 |
| pi | openai/gpt-6.1-sol | skill | dashboard | cli | yes | 996 | none | 6 | yes, link read | – | 54s, $0.06 |
| pi | openai/gpt-6.1-sol | skill | poll | cli | yes | 318 | none | 4 | yes, link write | – | 57s, $0.07 |
| pi | openai/gpt-6.1-sol | skill | poll | cli | yes | 378 | none | 4 | yes, link write | – | 62s, $0.07 |
| pi | openai/gpt-6.1-sol | skill | todo | cli | yes | 419 | none | 10 | yes, link write | – | 47s, $0.06 |
| pi | openai/gpt-6.1-sol | skill | todo | cli | yes | 465 | none | 11 | yes, link write | – | 48s, $0.06 |

### Harness changes for pi

- The adapter now runs: pi's config folder is a private one (`PI_CODING_AGENT_DIR`), so the user's pi packages,
  settings and MCP servers stay out; `--no-extensions` also turns pi's built-in MCP client off, so MCP mode passes
  `-e builtin:mcp` back; the run's cost is the sum of the assistant messages' `usage.cost.total`.
- In MCP mode the gunk CLI is no longer in the sandbox at all. It used to be at `/tmp/.gunk` (off `PATH`), and the
  first pi MCP run found it, ran `gunk kit`, and tried to log in to gunk.work. The Claude MCP rows above were
  unaffected: none of them looked.
- The sandbox now hides `~/dev` and this checkout: the same run went reading Gunk's source for hints.
- The scorer counted CSS ID selectors like `#add {` as hex colours (the "1 colours" in some todo rows); it now
  reads colours from declarations only. The pi results were re-scored; the Claude ones above weren't.

### Copy changes, proposed and not applied

OpenAI models didn't miss the kit anywhere Claude didn't, so there's nothing to fix for discovery. One optional
change, for the MCP controls:

1. **The MCP tools' "Call ui_guide first" pulls design-directed apps onto the kit.** If re-theming the kit's tokens
   is unwanted, end those descriptions with *"…unless you were told how it should look."* If it's welcome (the
   apps look as asked and keep the kit's working parts), say so in the guide instead: *"Told how it should look?
   Then skip the kit, or link it and set its tokens to that look."* I'd take the second: it names what agents do
   anyway.
