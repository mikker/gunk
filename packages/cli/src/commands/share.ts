import { bool, oneOf, str, UsageError } from "../args";
import { checkOpenUrl, launchBrowser } from "../browser";
import { itemPath } from "../client";
import { type Command, getItem, itemRef, openCapability, type ShareResult } from "../context";
import { urlLines } from "./items";

export const share: Command = {
  name: "share",
  usage: "<item> [--none|--read|--write] [--rotate view|edit|both]",
  summary: "Set link access and print the links: none (private), read (view link), write (view + edit links)",
  help: "With no access flag, keeps the current access (use it to print links, or with --rotate to revoke old ones).",
  flags: {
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
    const linkAccess = oneOf(ctx.args, ["none", "read", "write"] as const) ?? (await getItem(client, item)).item.linkAccess;
    const r = await client.json<ShareResult>("POST", itemPath(item, "/share"), { json: rotate ? { linkAccess, rotate } : { linkAccess } });
    ctx.result(r, () => {
      const lines = [`${r.item.title}: link access ${r.item.linkAccess}${rotate ? ` (rotated ${rotate})` : ""}.`, ...urlLines(r)];
      return lines;
    });
  },
};

export const open: Command = {
  name: "open",
  usage: "<item> [--print] [--read] [--ttl 1h]",
  summary: "Open an item in the browser through a short-lived owner link (--print only prints it)",
  help: "TOILET_BROWSER picks the browser command (arguments allowed, split like a shell's words; the URL goes last).",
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
      opened = await launchBrowser(checkOpenUrl(r.url, client.baseUrl), ctx.env.TOILET_BROWSER);
      if (!opened) ctx.warn("couldn't start a browser; here is the link");
    }
    ctx.result({ ...r, opened }, () => (opened ? `Opened ${r.url}` : r.url));
  },
};
