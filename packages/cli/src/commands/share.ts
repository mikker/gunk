import { ACCESS_FLAGS, audience, shareAccessInput } from "../access";
import { bool, oneOf, str, UsageError } from "../args";
import { checkOpenUrl, launchBrowser } from "../browser";
import { itemPath } from "../client";
import { type Command, getItem, itemRef, openCapability, type ShareResult } from "../context";
import { urlLines } from "./items";

export const share: Command = {
  name: "share",
  usage:
    "<item> [--none|--read|--write] [--rotate view|edit|both] [--team <team>|--no-team] [--team-access none|read|write]\n" +
    "       [--org-access none|read|write] [--owner <email>|--to-team]",
  summary: "Share an item: its link (none, read, write), its team and the org; prints the links",
  help:
    "--none/--read/--write set link access: private, a view link, or view + edit links. With no flag, keeps everything\n" +
    "(use it to print links, or with --rotate to revoke old ones). --team moves it to a team (--no-team out of one),\n" +
    "--team-access sets what its members get, --org-access what everyone in the org gets. --owner hands it to a person,\n" +
    "--to-team to its team. Changing sharing needs the item's owner, a team owner, or an admin.",
  flags: {
    ...ACCESS_FLAGS,
    "no-team": { type: "boolean" },
    owner: { type: "string" },
    "to-team": { type: "boolean" },
    none: { type: "boolean" },
    read: { type: "boolean" },
    write: { type: "boolean" },
    rotate: { type: "string" },
  },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const rotate = str(ctx.args, "rotate");
    if (rotate !== undefined && !["view", "edit", "both"].includes(rotate)) throw new UsageError("--rotate must be view, edit or both");
    const client = await ctx.client();
    const input: Record<string, unknown> = await shareAccessInput(ctx, client);
    const members = Object.keys(input).length > 0;
    const link = oneOf(ctx.args, ["none", "read", "write"] as const);
    if (link) input.linkAccess = link;
    // Servers from before teams require linkAccess: keep the current one when only rotating or printing links.
    else if (!members) input.linkAccess = (await getItem(client, item)).item.linkAccess;
    if (rotate) input.rotate = rotate;
    const r = await client.json<ShareResult>("POST", itemPath(item, "/share"), { json: input });
    ctx.result(r, () => {
      const who = r.item.teamAccess === undefined ? `link access ${r.item.linkAccess}` : `shared with ${describe(r.item)}`;
      return [`${r.item.title}: ${who}${rotate ? ` (rotated ${rotate})` : ""}.`, ...urlLines(r)];
    });
  },
};

/** "only its owner", or e.g. "the org (read), its team (write), the link (read)". */
function describe(m: Parameters<typeof audience>[0]): string {
  const a = audience(m);
  if (a === "private") return "nobody else";
  const names: Record<string, string> = { org: "the org", team: "its team", link: "the link" };
  return a
    .split(" ")
    .map((p) => {
      const [k, v] = p.split(":");
      return `${names[k!] ?? k} (${v})`;
    })
    .join(", ");
}

export const open: Command = {
  name: "open",
  usage: "<item> [--print] [--read] [--ttl 1h]",
  summary: "Open an item in the browser through a short-lived owner link (--print only prints it)",
  help: "GUNK_BROWSER picks the browser command (arguments allowed, split like a shell's words; the URL goes last).",
  flags: { print: { type: "boolean" }, read: { type: "boolean" }, ttl: { type: "string" } },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const client = await ctx.client();
    const ttl = str(ctx.args, "ttl");
    const r = await openCapability(client, item, { role: bool(ctx.args, "read") ? "read" : "write", ...(ttl ? { ttl } : {}) });
    const print = bool(ctx.args, "print");
    let opened = false;
    if (!print) {
      opened = await launchBrowser(checkOpenUrl(r.url, client.baseUrl), ctx.env.GUNK_BROWSER);
      if (!opened) ctx.warn("couldn't start a browser; here is the link");
    }
    ctx.result({ ...r, opened }, () => (opened ? `Opened ${r.url}` : r.url));
  },
};
