import { looksLikeId } from "./id";

export type ReferenceMode = "inline" | "preview" | "embed" | "app";
export type GunkReference = { id: string; label: string; mode: ReferenceMode; from: number; to: number };

/** Plain text in, Markdown out. Never interpolate a title as raw link syntax. */
export function formatReference(id: string, label: string, mode: ReferenceMode = "inline"): string {
  if (!looksLikeId(id) || !["inline", "preview", "embed", "app"].includes(mode)) throw new RangeError("Invalid reference");
  const safe = label.replace(/[\x00-\x1f\x7f]/g, " ").replace(/[\\[\]`*_~<>&!]/g, "\\$&");
  return mode === "inline" ? `[${safe}](gunk:${id})` : `![${safe}](gunk:${id}#${mode})`;
}

/** Canonical subset, not a Markdown renderer. Offsets are UTF-16, end exclusive.
 * Shape only: consumers must still resolve through the authenticated API. */
export function* scanReferences(body: string): Generator<GunkReference> {
  if (!body.includes("](gunk:")) return;
  let fence = "";
  let ticks = 0;
  const tokens = /\\.|`+|!?\[/g;
  const link = /\[((?:\\.|[^\\[\]`])*)\]\(gunk:([\w-]{32})(?:#(preview|embed|app))?\)/y;
  for (const line of body.matchAll(/[^\r\n]+|[\r\n]/g)) {
    const s = line[0];
    if (s === "\n" || s === "\r") continue;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(s)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && s.trim() === marker) fence = "";
      continue;
    }
    if (marker || /^(?:    | {0,3}\t)/.test(s)) {
      fence = marker ?? "";
      ticks = 0;
      continue;
    }
    tokens.lastIndex = 0;
    for (let token; (token = tokens.exec(s));) {
      const t = token[0];
      if (t.startsWith("`")) {
        if (!ticks || ticks === t.length) ticks = ticks ? 0 : t.length;
        continue;
      }
      if (ticks || t.startsWith("\\")) continue;
      const image = t === "![";
      link.lastIndex = token.index + Number(image);
      const match = link.exec(s);
      if (!match || image !== !!match[3] || !looksLikeId(match[2]!)) continue;
      tokens.lastIndex = link.lastIndex;
      yield {
        id: match[2]!, label: match[1]!.replace(/\\([!-/:-@[-`{-~])/g, "$1"),
        mode: (match[3] ?? "inline") as ReferenceMode,
        from: line.index + token.index, to: line.index + link.lastIndex,
      };
    }
  }
}

export function parseReferences(body: string): GunkReference[] {
  return Array.from(scanReferences(body));
}
