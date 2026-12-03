// A small client for the control API, with the bootstrap admin token.

import { SECRETS } from "./server";

export type Item = {
  id: string;
  title: string;
  linkAccess: "none" | "read" | "write";
  textRev: number;
  dataRev: number;
  accessVersion: number;
  expiresAt: string | null;
  deletingAt: string | null;
  fileCount: number;
  hasIndexHtml: boolean;
};

export type Created = { item: Item; viewUrl: string | null; editUrl: string | null };

export class Api {
  constructor(
    readonly base: string,
    readonly token: string = SECRETS.BOOTSTRAP_TOKEN,
  ) {}

  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.token}`);
    if (typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return fetch(this.base + path, { signal: AbortSignal.timeout(15_000), ...init, headers });
  }

  /** JSON request; throws on a non-2xx status. */
  async json<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    // any (default T): callers probe response fields in tests
    const res = await this.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  create(input: Record<string, unknown> = {}): Promise<Created> {
    return this.json<Created>("POST", "/api/items", { title: "e2e", ...input });
  }

  async putFile(id: string, path: string, body: BodyInit, contentType?: string): Promise<void> {
    const res = await this.fetch(`/api/items/${id}/files/${path.split("/").map(encodeURIComponent).join("/")}`, {
      method: "PUT",
      body,
      headers: contentType ? { "Content-Type": contentType } : {},
    });
    if (!res.ok) throw new Error(`PUT file ${path} -> ${res.status}: ${await res.text()}`);
  }

  share(id: string, linkAccess: "none" | "read" | "write", rotate?: "view" | "edit" | "both") {
    return this.json<{ item: Item; viewUrl: string | null; editUrl: string | null }>("POST", `/api/items/${id}/share`, {
      linkAccess,
      ...(rotate ? { rotate } : {}),
    });
  }

  /** An owner capability URL, `<base>/c/<cap>/`. */
  async open(id: string, role: "read" | "write" = "write"): Promise<string> {
    return (await this.json<{ url: string }>("POST", `/api/items/${id}/open`, { role })).url;
  }

  async text(id: string): Promise<string> {
    return (await this.json<{ body: string }>("GET", `/api/items/${id}?data=0`)).body;
  }

  async data(id: string): Promise<unknown> {
    return (await this.json<{ data: unknown }>("GET", `/api/items/${id}?body=0`)).data;
  }
}

/** Polls `fn` until it returns a truthy value, or throws after `ms`. */
export async function until<T>(fn: () => T | Promise<T>, ms = 5000, what = "condition"): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ""}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** ws:// URL for `<root>/<name>` from an artifact root URL ending in "/". */
export function wsUrl(rootUrl: string, name: string): string {
  return rootUrl.replace(/^http/, "ws") + name;
}
