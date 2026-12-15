// The body excerpt in each index row (IndexRow.excerpt): the opening of the
// Markdown, for the dashboard's cards. Pure.

import { INDEX_EXCERPT_CHARS } from "@gunk/shared";

/**
 * The body's opening, at most `max` UTF-16 units, as Markdown. Skips leading
 * blank lines and drops trailing whitespace. A longer body is cut at the last
 * line break that keeps at least half of `max`, else at the last space, else
 * hard (never inside a surrogate pair). "" for an empty or blank body.
 */
export function excerpt(text: string, max = INDEX_EXCERPT_CHARS): string {
  const start = /^(?:[ \t]*\r?\n)*/.exec(text)![0].length;
  if (text.length - start <= max) return text.slice(start).trimEnd();
  // One unit past the limit, so a break right at the limit counts.
  const head = text.slice(start, start + max + 1);
  const floor = Math.floor(max / 2);
  const nl = head.lastIndexOf("\n");
  if (nl >= floor) return head.slice(0, nl).trimEnd();
  const space = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\t"));
  if (space >= floor) return head.slice(0, space).trimEnd();
  let end = max;
  const c = head.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return head.slice(0, end);
}
