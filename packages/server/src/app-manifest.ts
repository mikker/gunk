// An item as a home-screen app: its web app manifest (`<root>/_manifest`) and
// the head tags injected into its index.html (head-inject.ts).
//
// From a share link, start_url and scope are the item root, with the link token
// in the path: the app opens without cookies, while the link is shared. From a
// private link (a capability, which expires), start_url is the relaunch page
// `/_/open/<id>` (open.ts), which opens the app under a fresh capability, and
// scope is the whole origin, so the relaunch, a sign-in and each new /c/ root
// stay inside the app.

import type { DocumentIcon } from "@gunk/shared";
import { escapeHtml } from "./markdown";
import type { HeadInfo } from "./head-inject";

export const LIGHT = "#ffffff";
export const DARK = "#18181b";

export type AppSubject = { title: string; icon?: DocumentIcon | undefined };

type ManifestIcon = { src: string; sizes: string; type: string; purpose: "any" | "maskable" };

export function appName(title: string): string {
  return title.trim() || "Untitled";
}

/**
 * The icons by what the item's icon can become: an emoji or a picture is best
 * as the SVG (the platform draws the emoji, and scales the picture); PNGs would
 * show the title's letter, so they're left out for them.
 */
export function manifestIcons(icon: DocumentIcon | undefined): ManifestIcon[] {
  if (icon?.kind === "emoji" || icon?.kind === "image") {
    return [
      { src: "./_icon/any", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "./_icon/any-maskable", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
    ];
  }
  return [
    { src: "./_icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "./_icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "./_icon/512-maskable", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
}

/** `relaunch`: the app's relaunch path, for a manifest served under a capability. */
export function appManifest(s: AppSubject, relaunch?: string): Record<string, unknown> {
  const name = appName(s.title);
  return {
    ...(relaunch && { id: relaunch }),
    name,
    short_name: name,
    start_url: relaunch ?? "./",
    scope: relaunch ? "/" : "./",
    display: "standalone",
    theme_color: LIGHT,
    background_color: LIGHT,
    icons: manifestIcons(s.icon),
  };
}

/**
 * The tags an app page gets, minus the ones it declares itself (each of its
 * own wins), or none if it opts out with `<meta name="gunk-install" content="off">`.
 * `root` is the item root ("/c/<cap>"), so the links hold under any `<base>`.
 */
export function appHeadTags(s: AppSubject, root: string, head: HeadInfo): string {
  if (head.metas.get("gunk-install")?.trim().toLowerCase() === "off") return "";
  const tags: string[] = [];
  if (!head.rels.has("manifest")) tags.push(`<link rel="manifest" href="${root}/_manifest">`);
  if (!head.rels.has("apple-touch-icon") && !head.rels.has("apple-touch-icon-precomposed")) {
    tags.push(`<link rel="apple-touch-icon" href="${root}/_icon/180">`);
  }
  const meta = (name: string, content: string, media?: string) =>
    head.metas.has(name) ? null : `<meta name="${name}" content="${escapeHtml(content)}"${media ? ` media="${media}"` : ""}>`;
  tags.push(
    ...[
      meta("mobile-web-app-capable", "yes"),
      meta("apple-mobile-web-app-capable", "yes"),
      meta("apple-mobile-web-app-title", appName(s.title)),
    ].filter((t) => t !== null),
  );
  if (!head.metas.has("theme-color")) {
    // A page that says it does dark mode gets a dark bar in dark mode; any other page is light.
    const dark = /\bdark\b/i.test(head.metas.get("color-scheme") ?? "");
    if (dark) {
      tags.push(`<meta name="theme-color" content="${LIGHT}" media="(prefers-color-scheme: light)">`);
      tags.push(`<meta name="theme-color" content="${DARK}" media="(prefers-color-scheme: dark)">`);
    } else tags.push(`<meta name="theme-color" content="${LIGHT}">`);
  }
  return tags.join("");
}
