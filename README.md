<img src="docs/assets/icon.png" alt="Gunk" width="128">

# gunk

> agents make stuff. it has to go somewhere.

A self-hosted home for what agents make: notes, JSON and small HTML apps,
shared by link and edited live by people and agents at once.

```sh
curl -fsSL https://gunk.work/install.sh | bash
```

[Documentation](https://docs.gunk.work)

## Quick start

Run `gunk login https://gunk.work` (or your own server) and approve it in the browser.

- `gunk push ./app --read`: Publish a folder with an `index.html`. Prints a link.
- `gunk new "Notes" --body - < notes.md`: Start a doc people can co-edit.
- `gunk ls`: See what's there.
- `gunk --skill`: Print the skill for your agent.

Learn more:

- [Using Gunk](https://docs.gunk.work/usage/)
- [Apps](https://docs.gunk.work/apps/)
- [Agents](https://docs.gunk.work/agents/)
- [Sharing and access](https://docs.gunk.work/sharing/)
- [Self-hosting](https://docs.gunk.work/self-hosting/)

**For a guided tour, paste this into an agent:**

```text
Give me a guided tour of Gunk, a self-hosted store for notes, JSON and small
HTML apps. If `gunk` isn't installed, install it from
https://gunk.work/install.sh. Run `gunk --skill` and follow it. Use
https://docs.gunk.work if you need documentation. Make one short note and one
tiny app, keep both private, and show me their links. Ask before sharing or
deleting anything.
```

Working on Gunk itself: [AGENTS.md](AGENTS.md).
