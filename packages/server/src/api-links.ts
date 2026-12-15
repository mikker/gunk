import {
  b64urlDecode, b64urlEncode, fromUtf8, GunkError, hmacB64url, looksLikeId, randomBytes, utf8, verifyId,
  type Grant, type ItemLinks, type Viewer,
} from "@gunk/shared";
import { type Ctx, indexStub, itemStub } from "./context";

type Direction = "outgoing" | "backlinks";

export async function itemLinks(c: Ctx, id: string, viewer: Viewer, grant: Grant): Promise<ItemLinks> {
  const q = c.url.searchParams;
  const raw = q.get("limit") ?? "10";
  if (!/^(?:[1-9]|1[0-9]|20)$/.test(raw)) throw new GunkError("bad_request", "limit must be 1-20");
  const limit = Number(raw);
  const continuing = q.has("outgoingCursor") || q.has("backlinksCursor");
  const after = q.get("after") ?? "";
  if (after && (continuing || !looksLikeId(after))) throw new GunkError("bad_request", "invalid after ID");
  const key = await c.key();

  // A stale candidate can be private. Encrypt its ID, not just sign it. Bind
  // each token to the root and direction; a cursor never confers access.
  let derived: Promise<CryptoKey> | undefined;
  function cursorKey() {
    return derived ??= hmacB64url(key, "links-cursor", "v1").then(secret =>
      crypto.subtle.importKey("raw", new Uint8Array(b64urlDecode(secret)!), "AES-GCM", false, ["encrypt", "decrypt"]));
  }
  const params = (direction: Direction, iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM", iv, additionalData: utf8(`${id}:${direction}`),
  });
  async function start(direction: Direction) {
    if (!continuing) return after;
    const token = q.get(`${direction}Cursor`);
    if (token === null) return null;
    // 12-byte IV, 32 ASCII bytes of ID, 16-byte authentication tag.
    const bytes = token.length === 80 && b64urlDecode(token);
    if (bytes) {
      const cipher = await cursorKey();
      try {
        const data = await crypto.subtle.decrypt(params(direction, bytes.slice(0, 12)), cipher, bytes.slice(12));
        return fromUtf8(new Uint8Array(data));
      } catch { /* invalid or mismatched cursor */ }
    }
    throw new GunkError("bad_request", "invalid links cursor");
  }

  const links = await indexStub(c.env).links(id, viewer, {
    outgoing: await start("outgoing"), backlinks: await start("backlinks"), limit: limit + 1,
  });
  async function trim(direction: Direction) {
    const rows = links[direction];
    if (rows.length <= limit) return;
    rows.pop(); // Never authorize the lookahead. Advance before filtering denied candidates.
    const iv = randomBytes(12);
    const data = await crypto.subtle.encrypt(params(direction, iv), await cursorKey(), utf8(rows[limit - 1]!.id));
    links[`${direction}Cursor`] = b64urlEncode(iv) + b64urlEncode(new Uint8Array(data));
  }
  await Promise.all([trim("outgoing"), trim("backlinks")]);

  // A revoke or delete can outrun its outbox. Recheck even for backlinks.
  const allowed = new Set<string>();
  const ids = [...new Set([...links.outgoing, ...links.backlinks].map(row => row.id))];
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(ids.slice(i, i + 8).map(async other => {
      if (!await verifyId(key, other)) return;
      if ((await itemStub(c.env, other).authorize(grant)).ok) allowed.add(other);
    }));
  }
  links.outgoing = links.outgoing.filter(row => allowed.has(row.id));
  links.backlinks = links.backlinks.filter(row => allowed.has(row.id));
  return links;
}
