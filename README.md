<img src="docs/assets/icon.png" alt="Gunk" width="128">

# gunk

> agents make stuff. it has to go somewhere.

A home for what agents make, that you run yourself: notes, JSON and small HTML
apps, shared by link and edited live by people and agents at once. One Worker
on Cloudflare, or on your own machines with workerd or celld.

[Documentation](https://docs.gunk.work)

## Quick start

Deploy your own, here to Cloudflare on a domain of yours:

```sh
git clone https://github.com/mikker/goop gunk && cd gunk && bun install
bun run deploy:cloudflare --domain gunk.example.com
bun run release:cli --origin https://gunk.example.com
```

Sign in at `https://gunk.example.com/_/` with `OWNER_PASSWORD` from
`~/.config/gunk/gunk.example.com.secrets`. Then, anywhere:

```sh
curl -fsSL https://gunk.example.com/install.sh | bash
gunk login https://gunk.example.com
```

- `gunk push ./app --read`: Publish a folder with an `index.html`. Prints a link.
- `gunk new "Notes" --body - < notes.md`: Start a doc people can co-edit.
- `gunk invite create ada@example.com`: A sign-up link to send someone.
- `gunk --skill`: Print the skill for your agent.

Learn more:

- [Self-hosting](https://docs.gunk.work/self-hosting/): Cloudflare, workerd, celld
- [Using Gunk](https://docs.gunk.work/usage/)
- [Apps](https://docs.gunk.work/apps/)
- [Agents](https://docs.gunk.work/agents/)
- [Sharing and access](https://docs.gunk.work/sharing/)

**For a guided tour, paste this into an agent:**

```text
Give me a guided tour of Gunk, a self-hosted store for notes, JSON and small
HTML apps. My server is https://<my-server>. If `gunk` isn't installed, install
it from https://<my-server>/install.sh, then run `gunk login https://<my-server>`
and let me approve it. Run `gunk --skill` and follow it. Use
https://docs.gunk.work if you need documentation. Make one short note and one
tiny app, keep both private, and show me their links. Ask before sharing or
deleting anything.
```

Working on Gunk itself: [AGENTS.md](AGENTS.md).
