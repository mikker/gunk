import { isJson, type Json } from "@toilet/shared";
import { UsageError } from "./args";

/** Parses a JSON command-line value. `-` reads stdin. */
export async function jsonArg(raw: string, what: string, stdin: () => Promise<string>): Promise<Json> {
  const text = raw === "-" ? await stdin() : raw;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    const hint = /^[^{["\d-]/.test(text.trim()) && !/^(true|false|null)$/.test(text.trim()) ? ` (a string needs quotes: '"${text.trim()}"')` : "";
    throw new UsageError(`${what} must be JSON${hint}`);
  }
  if (!isJson(v)) throw new UsageError(`${what} must be JSON`);
  return v;
}

/** `/todos/t1`; `todos/t1` gets its leading slash; `` and `/` mean the root. */
export function pointerArg(raw: string): string {
  if (raw === "" || raw === "/") return "";
  return raw.startsWith("/") ? raw : `/${raw}`;
}

/** The revision in an ETag like `"d12"` or `"t40"`. */
export function revFromEtag(etag: string | null): number | null {
  const m = /^(?:W\/)?"[dt](\d+)"$/.exec(etag?.trim() ?? "");
  return m ? Number(m[1]) : null;
}
