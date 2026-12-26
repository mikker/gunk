import type { Attribution, CommentsResponse, CommentThread } from "@gunk/shared";
import { bool, str, UsageError } from "../args";
import { itemPath } from "../client";
import { type Command, itemRef } from "../context";
import { relTime } from "../format";

export const comments: Command = {
  name: "comments",
  usage: "<item> [--all] | <item> add <text> --quote <text> | <item> reply <thread> <text> | <item> resolve|reopen <thread>",
  summary: "Comments on an item's text: list open threads, comment, reply, resolve",
  help:
    "add anchors the comment to the first occurrence of --quote in the body (copy it exactly). --all lists resolved\n" +
    "threads too. You can resolve threads you started; others' need edit access.",
  flags: { quote: { type: "string" }, all: { type: "boolean" } },
  args: [1, 4],
  async run(ctx) {
    const [rawItem, verb, a, b] = ctx.args.positionals as [string, string?, string?, string?];
    const item = itemRef(rawItem);
    const client = await ctx.client();
    const path = (thread?: string) => itemPath(item, thread ? `/comments/${encodeURIComponent(thread)}` : "/comments");
    const need = (n: number, usage: string) => {
      if (ctx.args.positionals.length !== n) throw new UsageError(`usage: gunk comments <item> ${usage}`);
    };

    if (verb === undefined) {
      const { threads } = await client.json<CommentsResponse>("GET", path());
      const shown = bool(ctx.args, "all") ? threads : threads.filter((t) => !t.resolved);
      ctx.result({ threads: shown }, () =>
        shown.length === 0 ? (threads.length ? "No open comments (--all shows resolved ones)." : "No comments.") : shown.map(describe).join("\n\n"),
      );
      return;
    }

    let thread: CommentThread;
    switch (verb) {
      case "add": {
        need(3, "add <text> --quote <text>");
        const quote = str(ctx.args, "quote");
        if (!quote) throw new UsageError("add needs --quote: the text in the body to comment on");
        thread = await client.json<CommentThread>("POST", path(), { json: { text: a, quote } });
        break;
      }
      case "reply":
        need(4, "reply <thread> <text>");
        thread = await client.json<CommentThread>("PATCH", path(a), { json: { reply: b } });
        break;
      case "resolve":
      case "reopen":
        need(3, `${verb} <thread>`);
        thread = await client.json<CommentThread>("PATCH", path(a), { json: { resolved: verb === "resolve" } });
        break;
      default:
        throw new UsageError(`unknown comments action "${verb}" (add, reply, resolve, reopen)`);
    }
    ctx.result(thread, () => describe(thread));
  },
};

function describe(t: CommentThread): string {
  const where = t.range ? "" : " (text removed)";
  const state = t.resolved ? `  resolved by ${who(t.resolved.by)} ${relTime(t.resolved.at)}` : "";
  return [
    `${t.id}  "${oneLine(t.quote, 60)}"${where}${state}`,
    ...t.comments.map((c) => `  ${who(c.by)}, ${relTime(c.createdAt)}: ${oneLine(c.text, 200)}`),
  ].join("\n");
}

function who(by: Attribution): string {
  const name = by.name ?? by.actor;
  return by.harness && by.harness !== "web" ? `${name} via ${by.harness}` : name;
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}
