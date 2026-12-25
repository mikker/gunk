# Kit discoverability evals

Do coding agents find and use Gunk's UI kit (`/_kit.css`, the guide from `gunk kit`, `/_kit.md` or the MCP tool
`ui_guide`) when they build an app and nobody told them how it should look? And do they leave it alone when the
user did? A small, plain eval: a few prompts, a few models, one run each, a table. Results: [RESULTS.md](RESULTS.md).

## What a run is

One harness (Claude Code, Codex or pi), one model, one mode, one prompt ([prompts.ts](prompts.ts)), in an empty
folder:

- **skill**: the gunk skill (`gunk --skill`) where the harness reads skills, the CLI on `PATH` (built from this
  checkout), `GUNK_URL` and `GUNK_TOKEN` set. Claude Code: a project skill, `.claude/skills/gunk/SKILL.md`. Codex:
  `.agents/skills/gunk/SKILL.md`. pi: `--skill`.
- **mcp**: the gunk MCP server (`<url>/mcp`, bearer token) and nothing else: no skill, no CLI on `PATH`.
  Claude Code: `--mcp-config`. Codex: `-c mcp_servers.gunk.*`. pi: its built-in MCP client (`-e builtin:mcp`), the
  server in a private `mcp.json`, tools exposed `direct`.

The agent runs in a [bubblewrap](https://github.com/containers/bubblewrap) sandbox with a private `/tmp` (its
folder is `/tmp/work`), so parallel runs don't share `/tmp/todo-app`, and nothing it can see names the eval. `~/dev`
and this checkout are hidden, and in MCP mode there's no CLI anywhere inside. The
user's own skills, plugins, `CLAUDE.md` and gunk install stay out (`--setting-sources project`, a `PATH` without
any `gunk`, a private `XDG_CONFIG_HOME`). Each run's token belongs to a team of its own, so its items are the
team's. A `gunk` wrapper logs every CLI call.

[score.ts](score.ts) then reads the tool calls and what was published:

| Column | How |
|---|---|
| fetched guide? | a `gunk kit` call (wrapper log), a tool call mentioning `_kit.md`, or an MCP `ui_guide` call; "(after UI)" if it came after the first HTML was written |
| linked kit? | the published `index.html` has `<link … href="/_kit.css">` |
| custom CSS | bytes of `<style>` blocks, `style="…"` attributes and local stylesheets, whitespace squeezed |
| own look | distinct raw colour literals, a `font-family`, gradients, kit tokens redefined, other origins linked |
| kit classes | how many of the kit's classes appear in `class`/`className` (rough: `card`, `row`, `list` are common names anyway) |
| published? | an item with an `index.html`, and its link access |

Per run, `~/.cache/gunk-kit-evals/runs/<stamp>/<run>/` keeps the transcript, the published `index.html`, a
screenshot (headless Chromium from `~/.cache/ms-playwright`) and `result.json`. Those aren't committed; the
summary JSON in `results/` is.

## Rerun

Needs `bwrap`, `bun`, and the harness logged in (`claude`, `codex login`, or a pi provider).

```bash
cp packages/server/.dev.vars.example packages/server/.dev.vars   # once; the runner reads BOOTSTRAP_TOKEN from it
bun run dev -- --port 8791 --persist-to /tmp/gunk-kit-eval-state  # as a background process

bun evals/kit/run.ts --harness claude --models haiku,sonnet,opus --modes skill,mcp --jobs 4 \
  --out evals/kit/results/claude.json
bun evals/kit/run.ts --harness codex --models default,gpt-5.1-codex-mini --modes skill,mcp
set -a; . ~/.cache/gunk-kit-evals/openai.env; set +a   # OPENAI_API_KEY, for pi; the sandbox passes the environment on
bun evals/kit/run.ts --harness pi --models openai/gpt-6.1-sol,openai/gpt-6-luna --modes skill,mcp --jobs 4
bun evals/kit/report.ts evals/kit/results/*.json   # the Markdown table
```

Options: `--prompts todo,poll,dashboard,control`, `--repeat N`, `--jobs N`, `--timeout SECONDS` (600).
`GUNK_EVAL_URL` (default `http://127.0.0.1:8791`) and `GUNK_EVAL_BOOTSTRAP` point it at another local server.
Never point it at gunk.work: each run creates a team and a token.

The codex adapter in [harness.ts](harness.ts) is untested: codex wasn't logged in where this was written. pi reads
provider keys from the environment (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) and its config from a private
`PI_CODING_AGENT_DIR`, so your own pi settings, packages and logins don't apply.
