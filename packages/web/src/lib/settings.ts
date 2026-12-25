// Pure helpers for Settings (PLAN-AUTH §4.4).

import { SLUG_MAX_LENGTH } from "@gunk/shared";
import type { Me } from "./me";

export type SectionId = "profile" | "appearance" | "tokens" | "agent" | "teams" | "users" | "invites" | "org";
export type Section = { id: SectionId; label: string };

export const SECTION_ICONS = {
  profile: "pencil",
  appearance: "contrast",
  tokens: "key",
  agent: "sparkle",
  teams: "users",
  users: "globe",
  invites: "link",
  org: "settings",
} as const satisfies Record<SectionId, string>;

/** What `me` sees: everyone their profile, tokens, agent key and teams; admins the org's people and settings; team owners invites. */
export function sections(me: Pick<Me, "admin" | "teams">): Section[] {
  const teamOwner = Object.values(me.teams).includes("owner");
  return [
    { id: "profile", label: "Profile" },
    { id: "appearance", label: "Appearance" },
    { id: "tokens", label: "API tokens" },
    { id: "agent", label: "Agent" },
    { id: "teams", label: "Teams" },
    ...(me.admin ? [{ id: "users" as const, label: "Users" }] : []),
    ...(me.admin || teamOwner ? [{ id: "invites" as const, label: "Invites" }] : []),
    ...(me.admin ? [{ id: "org" as const, label: "Organization" }] : []),
  ];
}

/** The section to show for `/settings/<section>`: the first one when it isn't one of yours. */
export function pickSection(all: Section[], want: string | null): SectionId {
  return all.find((s) => s.id === want)?.id ?? all[0]?.id ?? "tokens";
}

/** "Design Team!" -> "design-team", for a new team's slug. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");
}

/** "acme, example\nfoo" -> ["acme", "example", "foo"]: allowlists typed as text. */
export function parseList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

/** TTLs offered for tokens and invites ("" = never). */
export const TOKEN_TTLS = [
  { value: "", label: "Never expires" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "365d", label: "1 year" },
];
export const INVITE_TTLS = [
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];
