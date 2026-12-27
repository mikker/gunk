# @gunk/cli

`gunk`, the command line for Gunk (PLAN §7), and [SKILL.md](SKILL.md), the agent skill that teaches it.

## Install

```bash
curl -fsSL https://gunk.example.com/install.sh | bash   # your server's release binary, in ~/.local/bin
gunk update                                             # later
```

`gunk update [--check] [--version X] [--json]` reads `<server>/cli/latest.json` from the default server (or
`--server`; with none, the server the binary was released for; from source, none), checks the download's sha256 and swaps the binary in place.
A release binary also prints a one-line "update available" notice on stderr at most once a day (only on a terminal,
never with `--json`; cached in `~/.config/gunk/update-check.json`; `GUNK_NO_UPDATE_NOTICE=1` turns it off).

From a checkout (`gunk update` refuses there: use git):

```bash
cd packages/cli
bun link                 # puts `gunk` in ~/.bun/bin (add it to PATH)
bun run build            # or: a single binary at dist/gunk (bun build --compile)
```

Releases: `bun run release:cli --domain <server>` at the repo root (see AGENTS.md, "Deploying").

To give agents the skill, write it into a skills folder. `gunk --skill` prints the copy that matches
the installed CLI:
`mkdir -p ~/.agents/skills/gunk && gunk --skill > ~/.agents/skills/gunk/SKILL.md`.

## Use

```bash
gunk login https://gunk.example.com     # asks for the owner password, mints an API token
gunk login https://gunk.example.com --token-stdin < token.txt   # or use an existing token
gunk push ./my-app --read               # creates an item, uploads, prints links
gunk help                               # every command; `gunk <cmd> --help` for one
```

- Config: `~/.config/gunk/config.json` (mode 0600; `XDG_CONFIG_HOME` and `GUNK_CONFIG` move it). It holds named
  servers and a default; `--server <name>` picks another, with its own URL and token (the env vars are then ignored).
  Otherwise `GUNK_URL` / `GUNK_TOKEN` override it; `GUNK_URL` alone needs a configured server at that URL.
- Prefer `--token-stdin` over `--token`: a token on the command line ends up in shell history and `ps`.
- `login` without `--token` reads the password from a prompt, `--password-stdin`, or `GUNK_PASSWORD`, then creates
  an `admin` API token (`--scope rw|ro` for less) named `cli-<host>-<random>`.
- Attribution: every request sends `Gunk-Harness: cli` (`GUNK_HARNESS` overrides), and `Gunk-Thread` from
  `GUNK_THREAD` when set.
- `append` is PLAN §7's `push` for JSON arrays, renamed so it doesn't clash with `push` for files (`push-data` is an
  alias).
- `push` skips symlinks that lead outside the pushed folder (with a warning) and symlink loops. `--sync` is for folders
  only; `--dry-run` lists uploads and deletes without doing them.
- `import` makes a private item unless `--read`/`--write`, or `--keep-sharing` for the export's link access. With
  `--id` it overlays files; `--sync` deletes the ones the archive lacks.
- `open` only opens an http(s) link on the configured server. `GUNK_BROWSER` picks the browser command; it may carry
  arguments, split like shell words (no shell runs).
- `--json` on every command prints JSON to stdout; errors go to stderr as `{"error":{code,message,status?,details?,hint?}}`.
  Exit codes: 0 ok, 1 error, 2 usage.

## Layout

```
src/main.ts        entry: command table, help, error output
src/update.ts      releases, versions, binary swap   src/notice.ts   the daily update notice
src/build-info.ts  version and origin (--define)
src/args.ts        argv parser            src/config.ts   config file and server resolution
src/client.ts      /api client, errors    src/context.ts  what commands share (Ctx, item helpers)
src/tar.ts         ustar writer/reader    src/walk.ts     files to push
src/commands/*.ts  one file per command group
```

## Tests

`bun run test` runs the unit tests and `src/cli.e2e.test.ts`, which boots `wrangler dev` with throwaway secrets and
state and drives the CLI end to end. `bun run test:unit` skips it.
