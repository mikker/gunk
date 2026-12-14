// Human output helpers.

import type { OwnerItemMeta } from "@goop/shared";
import { audience } from "./access";

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** "3m ago", "in 2d". */
export function relTime(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  const abs = Math.abs(ms);
  const units: [number, string][] = [
    [86_400_000 * 365, "y"],
    [86_400_000, "d"],
    [3_600_000, "h"],
    [60_000, "m"],
    [1000, "s"],
  ];
  let s = "now";
  for (const [size, u] of units) {
    if (abs >= size) {
      s = `${Math.floor(abs / size)}${u}`;
      break;
    }
  }
  if (s === "now") return s;
  return ms < 0 ? `${s} ago` : `in ${s}`;
}

/** Left-aligned columns separated by two spaces. */
export function table(rows: string[][], header?: string[]): string {
  const all = header ? [header, ...rows] : rows;
  const widths: number[] = [];
  for (const r of all) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
  return all.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ").trimEnd()).join("\n");
}

export function lifecycle(m: Pick<OwnerItemMeta, "pinned" | "expiresAt">): string {
  if (m.pinned) return "pinned";
  if (m.expiresAt) return `expires ${relTime(m.expiresAt)}`;
  return "no expiry";
}

export function itemSummary(m: OwnerItemMeta): string[] {
  const lines = [`${m.title}  ${m.id}${m.slug ? `  (${m.slug})` : ""}`];
  if (m.tags.length) lines.push(`tags:    ${m.tags.join(", ")}`);
  if (m.ownerId !== undefined) {
    lines.push(`owner:   ${m.ownerId ?? "its team"}${m.teamId ? `   team ${m.teamId}` : ""}`);
    lines.push(`shared:  ${audience(m)}   ${lifecycle(m)}`);
  } else lines.push(`access:  ${m.linkAccess}   ${lifecycle(m)}`);
  lines.push(`revs:    text ${m.textRev}, data ${m.dataRev}`);
  lines.push(`files:   ${m.fileCount} (${bytes(m.totalBytes)})${m.hasIndexHtml ? ", has index.html" : ""}`);
  lines.push(`updated: ${relTime(m.updatedAt)} by ${m.updatedBy.actor}${m.updatedBy.harness ? ` via ${m.updatedBy.harness}` : ""}`);
  return lines;
}
