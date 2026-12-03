import { bool, int, UsageError } from "../args";
import { ApiError, type Client, itemPath, pointerPath } from "../client";
import { type Command, itemRef } from "../context";
import { jsonArg, pointerArg, revFromEtag } from "../json-arg";

type WriteResult = { dataRev: number; index?: number };

type Op = "set" | "merge" | "append" | "del";
const METHOD: Record<Op, string> = { set: "PUT", merge: "PATCH", append: "POST", del: "DELETE" };

function dataCommand(op: Op, summary: string, help?: string): Command {
  const takesValue = op !== "del";
  return {
    name: op,
    usage: takesValue ? `<item> </pointer> <json>|-` : "<item> </pointer>",
    summary,
    ...(help ? { help } : {}),
    flags: { "if-rev": { type: "string" }, ...(op === "set" ? { force: { type: "boolean" } } : {}) },
    args: takesValue ? [3, 3] : [2, 2],
    async run(ctx) {
      const [rawItem, rawPtr, rawValue] = ctx.args.positionals as [string, string, string | undefined];
      const item = itemRef(rawItem);
      const path = pointerArg(rawPtr);
      const value = takesValue ? await jsonArg(rawValue!, "the value", () => ctx.readStdin()) : undefined;
      let ifRev = int(ctx.args, "if-rev");
      const client = await ctx.client();
      if (op === "set" && bool(ctx.args, "force")) {
        if (ifRev !== undefined) throw new UsageError("use --if-rev or --force, not both");
        ifRev = await currentDataRev(client, item);
      }
      const url = itemPath(item, `/data${pointerPath(path)}`);
      const body = op === "append" ? { value } : value;
      let r: WriteResult;
      try {
        r = await client.json<WriteResult>(METHOD[op], url, {
          ...(body !== undefined ? { json: body } : {}),
          headers: ifRev !== undefined ? { "If-Match": `"d${ifRev}"` } : {},
        });
      } catch (e) {
        throw withDataHint(e, op);
      }
      ctx.result({ id: item, op, path, ...r }, () =>
        op === "append" ? `Appended at ${path || "/"}/${r.index} (data rev ${r.dataRev}).` : `${verb(op)} ${path || "/"} (data rev ${r.dataRev}).`,
      );
    },
  };
}

function verb(op: Op): string {
  return op === "set" ? "Set" : op === "merge" ? "Merged into" : "Deleted";
}

export async function currentDataRev(client: Client, item: string): Promise<number> {
  const res = await client.request("GET", itemPath(item, "/data"));
  await res.body?.cancel();
  const rev = revFromEtag(res.headers.get("etag"));
  if (rev === null) throw new Error("the server sent no data revision");
  return rev;
}

function withDataHint(e: unknown, op: Op): unknown {
  if (!(e instanceof ApiError)) return e;
  const rev = typeof e.details?.dataRev === "number" ? e.details.dataRev : undefined;
  if (e.code === "precondition_required") {
    e.hint = `replacing an object or the root needs a revision: use \`merge\`, or \`set --if-rev ${rev ?? "<dataRev>"}\` (or --force to take the current one)`;
  } else if (e.code === "conflict" && rev !== undefined) {
    e.hint = `someone else wrote first: data is at rev ${rev}; re-read with \`toilet get\` and retry`;
  } else if (e.code === "conflict" && op !== "del") {
    e.hint = "a value on the way is not an object (or the array index is out of range)";
  }
  return e;
}

export const set = dataCommand(
  "set",
  "Replace the JSON value at a pointer",
  "Replacing an object or the root needs --if-rev <dataRev> (from `get --json`) or --force; prefer merge.",
);
export const merge = dataCommand("merge", "Merge-patch (RFC 7396) the value at a pointer; null deletes a key");
export const append = dataCommand(
  "append",
  "Push a value onto the array at a pointer (PLAN's `push`; renamed so it doesn't clash with file push)",
);
export const del = dataCommand("del", "Delete the value at a pointer");
