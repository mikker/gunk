import { createContext } from "preact";
import type { ListRow } from "@gunk/shared";
import { useEffect, useState } from "preact/hooks";
import { Api } from "./api";
import { getMe, useMe, type Me } from "./me";

export const SearchEnabled = createContext(true);

export type DocumentHit = Pick<ListRow, "id" | "title" | "icon" | "excerpt" | "slug" | "tags" | "hasIndexHtml" | "expiresAt">;

// Never persist titles or excerpts. Only seed from the default visible scope,
// not Everything (admin), and never carry results through a session change.
let cache: { owner: Me; rows: DocumentHit[]; until: number } | undefined;
let recent: string[] = [];
let generation = 0;
export function clearSearch() {
  cache = undefined;
  recent = [];
  generation++;
}
export function forgetDocument(id: string) {
  if (cache) cache.rows = cache.rows.filter(row => row.id !== id);
  recent = recent.filter(x => x !== id);
}
export function rememberDocument(id: string) {
  recent = [id, ...recent.filter(x => x !== id)].slice(0, 20);
}
export function seedSearch(owner: Me | null, rows: ListRow[]) {
  if (!owner || owner !== getMe()) return;
  cache = { owner, until: Date.now() + 30000, rows: rows
    // Re-check team and shared grants on the server before showing those titles.
    .filter(row => owner.uid && row.ownerId === owner.uid)
    .map(({ id, title, icon, excerpt, slug, tags, hasIndexHtml, expiresAt }) =>
      ({ id, title, icon, excerpt, slug, tags, hasIndexHtml, expiresAt })) };
}

export function isCachedOwnerHit(id: string): boolean {
  return !!cache && cache.owner === getMe() && cache.until > Date.now() && cache.rows.some(row => row.id === id);
}

export function matches(rows: DocumentHit[], query: string, exclude?: string, limit = 20): DocumentHit[] {
  const q = query.trim().toLowerCase();
  const score = (r: DocumentHit) => {
    const title = r.title.toLowerCase();
    if (!q) return recent.includes(r.id) ? recent.indexOf(r.id) : Infinity;
    return title === q ? 0 : title.startsWith(q) ? 1 : title.includes(q) ? 2 : 3;
  };
  return rows.filter(r => r.id !== exclude && (!r.expiresAt || Date.parse(r.expiresAt) > Date.now()) &&
    (!q || [r.title, r.excerpt, r.slug, ...r.tags].some(s => s?.toLowerCase().includes(q))))
    .sort((a,b) => score(a) - score(b)).slice(0, limit);
}

/** Mount while picking. Local results are provisional; a response replaces, never unions. `off`: no documents. */
export function useDocumentSearch(query: string, exclude?: string, limit = 20, appsOnly = false, off = false) {
  const owner = useMe();
  const q = query.trim();
  const [result, setResult] = useState<{owner: Me; q: string; appsOnly: boolean; rows: DocumentHit[]; failed: boolean}>();
  const epoch = generation;
  useEffect(() => {
    setResult(undefined);
    if (!owner || off) return;
    const controller = new AbortController();
    const valid = () => !controller.signal.aborted && owner === getMe() && epoch === generation;
    const timer = setTimeout(async () => {
      try {
        const { items } = await Api.list(appsOnly ? { q, hasIndexHtml: true } : { q }, controller.signal);
        if (!valid()) return;
        if (!q && !appsOnly) seedSearch(owner, items);
        setResult({owner, q, appsOnly, rows: items, failed: false});
      } catch {
        if (valid()) {
          if (!appsOnly) cache = undefined;
          setResult({owner, q, appsOnly, rows: [], failed: true});
        }
      }
    }, q ? 100 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [owner, q, appsOnly, epoch, off]);
  if (off) return { hits: [] as DocumentHit[], loading: false, failed: false };
  const response = result?.owner === owner && result?.q === q && result.appsOnly === appsOnly ? result : null;
  const local = cache && cache.owner === owner && cache.until > Date.now() ? cache.rows : [];
  const rows = response?.rows ?? local;
  const hits = matches(appsOnly ? rows.filter(row => row.hasIndexHtml) : rows, q, exclude, limit);
  return { hits, loading: !response, failed: !!response?.failed };
}

/** Warm the visible list for direct editor launches. */
export function warmSearch(owner: Me) {
  const epoch = generation;
  if (cache?.owner === owner && cache.until > Date.now()) return;
  void Api.list({}).then(({items}) => {
    if (epoch === generation && (!cache || cache.owner !== owner || cache.until <= Date.now())) seedSearch(owner, items);
  }, () => {});
}
