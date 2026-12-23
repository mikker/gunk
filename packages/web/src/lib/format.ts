// Display helpers. Pure.

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 minutes ago", "in 2 days", "just now". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  for (const [unit, ms] of UNITS) {
    if (abs >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return diff > 0 ? "in a moment" : "just now";
}

/** Short countdown for an expiry: "3d", "5h", "12m", "soon". */
export function shortUntil(iso: string, now: number = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 60_000) return "soon";
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)}d`;
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 60_000)}m`;
}

/** "Wed 3 Dec, 10:00", in the reader's locale. */
export function longDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * An Attribution for people: yourself is "You" ("owner" in records from before
 * users and teams, or `user:<your uid>`); a user by their recorded name; "token:codex"
 * is codex, "guest:3fa2" a guest.
 */
export function actorName(actor: string, name?: string | null, me?: string | null): string {
  if (actor === "owner") return me === undefined || me === null || me === "usr_owner" ? "You" : "Owner";
  if (actor.startsWith("user:")) {
    if (me && actor.slice(5) === me) return "You";
    return name || "Someone";
  }
  if (name) return name;
  if (actor.startsWith("token:")) return actor.slice(6);
  if (actor.startsWith("guest:")) return `Guest ${actor.slice(6)}`;
  return actor;
}

/** A stable palette index for a string. */
export function hueIndex(s: string, n: number): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % n;
}

/** The line under a document's title: "Created just now", "Updated 3 minutes ago by codex". */
export function docStamp(
  m: { createdAt: string; updatedAt: string; createdBy: { actor: string; name?: string }; updatedBy: { actor: string; name?: string } },
  now: number = Date.now(),
  me: string | null = null,
): string {
  // Untouched since it was made (a minute's grace for the first save).
  const created = Date.parse(m.updatedAt) - Date.parse(m.createdAt) < 60_000;
  const a = created ? m.createdBy : m.updatedBy;
  const who = actorName(a.actor, a.name, me);
  const by = who === "You" ? "" : ` by ${who}`;
  return `${created ? "Created" : "Updated"} ${relativeTime(created ? m.createdAt : m.updatedAt, now)}${by}`;
}

/** Short age for a dense list: "now", "5m", "3h", "2d", "3w", "4mo", "1y". */
export function shortAgo(iso: string, now: number = Date.now()): string {
  const ms = Math.max(0, now - Date.parse(iso));
  if (ms < 60_000) return "now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  if (ms < 7 * 86_400_000) return `${Math.floor(ms / 86_400_000)}d`;
  if (ms < 30 * 86_400_000) return `${Math.floor(ms / (7 * 86_400_000))}w`;
  if (ms < 365 * 86_400_000) return `${Math.floor(ms / (30 * 86_400_000))}mo`;
  return `${Math.floor(ms / (365 * 86_400_000))}y`;
}
