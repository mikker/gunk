import { type DocumentIcon, GunkError } from "@gunk/shared";

// Unicode's recommended emoji sequences (flags, keycaps, ZWJ families, etc.)
// plus standalone symbols with or without the emoji selector, even for ⭐️.
const emoji = new RegExp(String.raw`^(?:\p{RGI_Emoji}|[\p{Emoji}--\p{Emoji_Component}]\uFE0F?)$`, "v");
const webp = "data:image/webp;base64,";

function isWebP(value: string): boolean {
  if (value.length > 8192 || !value.startsWith(webp)) return false;
  const encoded = value.slice(webp.length);
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  const bytes = atob(encoded);
  return bytes.startsWith("RIFF") && bytes.startsWith("WEBPVP8", 8) && btoa(bytes) === encoded;
}

export function parseIcon(input: unknown): DocumentIcon | null {
  if (input === null) return null;
  if (typeof input === "object" && "kind" in input && "value" in input && typeof input.value === "string") {
    const { kind, value } = input;
    if (kind === "phosphor" && value.length <= 100 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)) return { kind, value };
    if (kind === "emoji" && value.length <= 64 && emoji.test(value)) return { kind, value };
    if (kind === "image" && isWebP(value)) return { kind, value };
  }
  throw new GunkError("bad_request", "Expected a Phosphor name, one emoji, a WebP data URL (max 8192 characters), or null");
}
