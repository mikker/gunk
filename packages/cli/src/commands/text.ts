import { int, str, UsageError } from "../args";
import { ApiError, itemPath } from "../client";
import { type Command, itemRef } from "../context";
import { revFromEtag } from "../json-arg";

export const text: Command = {
  name: "text",
  usage: "<item> [--replace <old> --with <new> | --set <file>|- [--if-rev n]]",
  summary: "Print the Markdown body, patch it (--replace), or replace it whole (--set)",
  help:
    "--replace swaps one exact, unique occurrence and merges with concurrent edits: prefer it.\n" +
    "--set replaces the whole body at the revision it read (or --if-rev), failing if anyone wrote since.",
  flags: {
    set: { type: "string" },
    replace: { type: "string" },
    with: { type: "string" },
    "if-rev": { type: "string" },
  },
  args: [1, 1],
  async run(ctx) {
    const item = itemRef(ctx.args.positionals[0]!);
    const setArg = str(ctx.args, "set");
    const oldText = str(ctx.args, "replace");
    const newText = str(ctx.args, "with");
    const ifRev = int(ctx.args, "if-rev");
    if (setArg !== undefined && (oldText !== undefined || newText !== undefined)) throw new UsageError("use --set or --replace, not both");
    if ((oldText === undefined) !== (newText === undefined)) throw new UsageError("--replace needs --with (and the other way round)");
    if (ifRev !== undefined && setArg === undefined) throw new UsageError("--if-rev goes with --set");
    const client = await ctx.client();

    if (oldText !== undefined) {
      if (oldText === "") throw new UsageError("--replace text must not be empty");
      try {
        const r = await client.json<{ textRev: number }>("POST", itemPath(item, "/text/patch"), { json: { oldText, newText } });
        ctx.result({ id: item, ...r }, () => `Replaced (text rev ${r.textRev}).`);
      } catch (e) {
        if (e instanceof ApiError && e.code === "conflict") {
          e.hint = "the text to replace must occur exactly once: include more surrounding context (see `gunk get <item> --body`)";
        }
        throw e;
      }
      return;
    }

    if (setArg !== undefined) {
      const body = setArg === "-" ? await ctx.readStdin() : await readFile(setArg);
      let rev = ifRev;
      if (rev === undefined) {
        const res = await client.request("GET", itemPath(item, "/text"));
        await res.body?.cancel();
        const r = revFromEtag(res.headers.get("etag"));
        if (r === null) throw new Error("the server sent no text revision");
        rev = r;
      }
      try {
        const r = await client.json<{ textRev: number }>("PUT", itemPath(item, "/text"), {
          body,
          headers: { "Content-Type": "text/markdown; charset=utf-8", "If-Match": `"t${rev}"` },
        });
        ctx.result({ id: item, ...r }, () => `Replaced the body (text rev ${r.textRev}).`);
      } catch (e) {
        if (e instanceof ApiError && e.code === "conflict") {
          e.hint = `the body changed since rev ${rev}; don't overwrite it: use \`gunk text <item> --replace <old> --with <new>\``;
        }
        throw e;
      }
      return;
    }

    const res = await client.request("GET", itemPath(item, "/text"));
    const body = await res.text();
    ctx.result({ id: item, body, textRev: revFromEtag(res.headers.get("etag")) }, () => body, { raw: true });
  },
};

async function readFile(path: string): Promise<string> {
  const f = Bun.file(path);
  if (!(await f.exists())) throw new UsageError(`no such file: ${path}`);
  return f.text();
}
