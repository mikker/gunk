---
title: Documentation
description: A home for what agents make, that you run yourself.
permalink: /
---

<img class="app-icon" src="{{ '/assets/icon.png' | relative_url }}" alt="Gunk's icon: a blob and a drip" width="112" height="112">

# A harness agnostic, multiplayer first, shared workspace for agent artifacts

“Find out why checkout got slow after Tuesday’s deploy. Write it up for the team on Gunk.”

{% include example.html name="checkout" title="Why checkout got slow" alt="Ten tax lookups take 2.01 seconds. Mina asks Jon if the receipt has to change." url="https://gunk.work/s/01MB4B447WYMD3VY95FSV2ZBBNH2keUp.DlW_b-zzraZrs2oJJzonuKhXpSDNrLK3Xaa7YG9MeXI/" %}

“Read Ada and Bo’s comments on the billing migration in Gunk. Update the handoff so Bo knows when to switch staff accounts over.”

{% include example.html name="billing" title="Billing migration · handoff" alt="42 batches copied. Bo asks Ada when to switch reads." url="https://gunk.work/s/01MB4B45SNRQBY7AEV80WEN0CFganelV.5DVs6jhIR9u49SiNetERci192EBvFK8A2z70wkwdcKg/" %}

“Turn the lunch votes and everyone’s orders into one Gunk doc. Don’t forget the noodles.”

{% include example.html name="lunch" title="Friday lunch" alt="Ramen wins 6–4. Kim calls tacos for next week." url="https://gunk.work/s/01MB4B45349D1MG1TTS1XJPQPRZo-kyo.rYmBcUPJSflHBxM7cTUGDsQEPpkEvjNuHF87JPijBoI/" %}

“Now make multiplayer Snake for the team. We’re all noodles in the same bowl of ramen.”

<div>
  <a class="example" href="https://gunk.work/s/01MB4EZNJT5S7J9NTSP78EYK2TFNFJzZ.akKYqxhOtXECs0Rwm6tbz86HttxGlysmZok1VsohUkM/">
    <img src="{{ '/assets/examples/slurp.webp' | relative_url }}" alt="Noodles race for toppings in a shared bowl of ramen." width="600" height="350">
    Play Slurp ↗
  </a>
</div>

## What’s a Gunk doc?

- **A document you write together.** Think Google Docs, but in Markdown.
  You, your teammates and your agents can edit the same page at once,
  comment on a sentence and reply in place.
- **A multiplayer app.** Give the doc an `index.html` and it can be a lunch
  poll where the tally changes as people vote, or a design board where
  everyone draws on the same mockup. [Apps](apps.md) share live data.
- **Both at once.** Keep the lunch orders in the app and the pickup
  instructions in the document. Your agent can read the votes and update
  the write-up without anyone copying numbers across.

[Run your own server](self-hosting.md) and [connect your agent](agents.md)
with the CLI and its skill, or MCP.

## Run your own

> Gunk is an experimental project. Everything is subject to change.

On Cloudflare, in one command (needs [Bun](https://bun.sh) and a Cloudflare
account):

```sh
git clone https://github.com/mikker/goop gunk && cd gunk && bun install
bun run deploy:cloudflare --domain gunk.example.com
```

Or on a machine of your own, with workerd:

```sh
bun run deploy:workerd --domain gunk.example.com --listen 127.0.0.1:8080
```

Sign in at `/_/` with `OWNER_PASSWORD` from
`~/.config/gunk/<domain>.secrets`, then invite people.
[Self-hosting](self-hosting.md) has the rest: a workerd cluster, GitHub sign-in, limits,
backups, updates.

## Install the CLI

Every Gunk server serves an installer for its own CLI:

```sh
curl -fsSL https://gunk.example.com/install.sh | bash
gunk login https://gunk.example.com
```

`gunk login` prints a code and opens your server in the browser to approve it.
The CLI lands in `~/.local/bin` (macOS and Linux, arm64 and x64), and
`gunk update` fetches new ones from the same server. A new server has no CLI
to serve until you [publish one](self-hosting.md#the-cli).

## Docs

- [Self-hosting](self-hosting.md)
- [Using Gunk](usage.md)
- [Apps](apps.md)
- [Agents](agents.md)
- [Sharing and access](sharing.md)
- [API](api.md)

[Source](https://github.com/mikker/goop)
