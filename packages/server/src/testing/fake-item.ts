// A small in-memory stand-in for ItemDO (Lane B owns the real one), so the
// Worker can be tested before and independently of it. It follows the access
// table in rpc.ts; data supports set/merge at any pointer, text is a string.
// Test code only.

import {
  type Caller,
  type CapabilityRole,
  type CreateItemInput,
  type DataWrite,
  type DataWriteResult,
  dataEtag,
  err,
  type FileEntry,
  type FilesSummary,
  formatLinkToken,
  getItemFetchContext,
  type Grant,
  importSigningKey,
  linkSecretMatches,
  deriveLinkSecret,
  type HistoryEntry,
  type ItemDORpc,
  type ItemMeta,
  type ItemSnapshot,
  type Json,
  LIMITS,
  type MetaPatch,
  ok,
  type OwnerItemMeta,
  parseIfMatch,
  parsePointer,
  type PublicItemMeta,
  type ResolvedAccess,
  type RpcResult,
  type ShareInput,
  type ShareTokens,
  textEtag,
  toOwnerMeta,
  type Role,
  errorResponse,
  type OpenedCapability,
  type CommentThread,
} from "@gunk/shared";

export class FakeItem implements ItemDORpc {
  constructor(private readonly signingSecret: string) {}

  // Comments live in the real ItemDO only (comments.workers.test.ts).
  async listComments(): Promise<RpcResult<CommentThread[]>> {
    return ok([]);
  }
  async addComment(): Promise<RpcResult<CommentThread>> {
    return err("bad_request", "comments need the real ItemDO");
  }
  async updateComment(): Promise<RpcResult<CommentThread>> {
    return err("bad_request", "comments need the real ItemDO");
  }
  meta: ItemMeta | null = null;
  data: Json = {};
  text = "";
  files = new Map<string, FileEntry>();

  async create(input: CreateItemInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    if (this.meta) return err("conflict", "exists");
    const now = new Date().toISOString();
    this.meta = {
      id: input.id,
      slug: input.slug,
      title: input.title,
      tags: input.tags,
      linkAccess: "none",
      viewTokenGen: 0,
      editTokenGen: 0,
      accessVersion: 0,
      ownerId: input.ownerId,
      teamId: input.teamId,
      teamAccess: input.teamAccess,
      orgAccess: input.orgAccess,
      pinned: input.pinned,
      expiresAt: input.expiresAt,
      deletingAt: null,
      textRev: 0,
      dataRev: 0,
      metaVersion: 1,
      hasIndexHtml: false,
      fileCount: 0,
      totalBytes: 0,
      createdBy: input.by,
      updatedBy: input.by,
      createdAt: now,
      updatedAt: now,
    };
    this.text = input.body ?? "";
    this.data = input.data ?? {};
    const tokens = await this.applyShare({ linkAccess: input.linkAccess });
    return ok({ meta: await this.ownerMeta(), tokens });
  }

  private key() {
    return importSigningKey(this.signingSecret);
  }

  private async tokens(): Promise<ShareTokens> {
    const m = this.meta!;
    const k = await this.key();
    return {
      viewToken: m.linkAccess !== "none" ? formatLinkToken(m.id, await deriveLinkSecret(k, m.id, "view", m.viewTokenGen)) : null,
      editToken: m.linkAccess === "write" ? formatLinkToken(m.id, await deriveLinkSecret(k, m.id, "edit", m.editTokenGen)) : null,
    };
  }

  private async ownerMeta(): Promise<OwnerItemMeta> {
    return toOwnerMeta(this.meta!, await this.tokens());
  }

  private async applyShare(input: ShareInput): Promise<ShareTokens> {
    const m = this.meta!;
    const rotated = input.rotate !== undefined;
    if (input.rotate === "view" || input.rotate === "both") m.viewTokenGen++;
    if (input.rotate === "edit" || input.rotate === "both") m.editTokenGen++;
    const linkAccess = input.linkAccess ?? m.linkAccess;
    if (linkAccess !== m.linkAccess || rotated) m.accessVersion++;
    m.linkAccess = linkAccess;
    return this.tokens();
  }

  /** The access table from rpc.ts. */
  async resolve(grant: Grant): Promise<RpcResult<ResolvedAccess>> {
    const m = this.meta;
    if (!m) return err("not_found", "no such item");
    if (m.deletingAt) return err("gone", "item deleted");
    const av = m.accessVersion;
    switch (grant.kind) {
      case "user":
        if (!grant.admin && grant.uid !== m.ownerId) return err("not_found", "no such item");
        return ok({ role: "owner", write: grant.scope !== "ro", member: true, accessVersion: av });
      case "cap":
        if (grant.accessVersion !== av) return err("forbidden", "capability revoked");
        return ok({ role: grant.role, write: grant.role !== "view", member: false, accessVersion: av });
      case "link": {
        const k = await this.key();
        if (m.linkAccess === "write" && (await linkSecretMatches(k, m.id, "edit", m.editTokenGen, grant.secret))) {
          return ok({ role: "edit", write: true, member: false, accessVersion: av });
        }
        if (m.linkAccess !== "none" && (await linkSecretMatches(k, m.id, "view", m.viewTokenGen, grant.secret))) {
          return ok({ role: "view", write: false, member: false, accessVersion: av });
        }
        return err("forbidden", "invalid link");
      }
    }
  }

  private async need(caller: Caller, opts: { owner?: boolean; write?: boolean }): Promise<RpcResult<ResolvedAccess>> {
    const r = await this.resolve(caller.grant);
    if (!r.ok) return r;
    if (opts.owner && r.value.role !== "owner") return err("forbidden", "owner only");
    if (opts.write && !r.value.write) return err("read_only", "read-only");
    return r;
  }

  private summary(): FilesSummary {
    let totalBytes = 0;
    for (const f of this.files.values()) totalBytes += f.size;
    return { fileCount: this.files.size, totalBytes, hasIndexHtml: this.files.has("index.html") };
  }

  async getMeta(caller: Caller): Promise<RpcResult<OwnerItemMeta>> {
    const r = await this.need(caller, { owner: true });
    return r.ok ? ok(await this.ownerMeta()) : r;
  }
  async getItem(caller: Caller, opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>> {
    const r = await this.need(caller, { owner: true });
    if (!r.ok) return r;
    const m = this.meta!;
    return ok({
      meta: await this.ownerMeta(),
      access: r.value,
      files: [...this.files.values()],
      textRev: m.textRev,
      dataRev: m.dataRev,
      ...(opts.body ? { body: this.text } : {}),
      ...(opts.data ? { data: this.data } : {}),
    });
  }
  async patchMeta(caller: Caller, patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    Object.assign(this.meta!, patch);
    if (patch.icon === null) delete this.meta!.icon;
    this.meta!.metaVersion++;
    return ok(await this.ownerMeta());
  }
  async share(caller: Caller, input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    const tokens = await this.applyShare(input);
    return ok({ meta: await this.ownerMeta(), tokens });
  }
  async openCapability(caller: Caller, role: CapabilityRole): Promise<RpcResult<OpenedCapability>> {
    const r = await this.need(caller, { owner: true });
    // The fake knows two rules: the admin override and ownership.
    const rule = caller.grant.kind === "user" && caller.grant.admin ? "admin" : "owner";
    return r.ok ? ok({ accessVersion: this.meta!.accessVersion, role: role === "read" ? "view" : r.value.role, rule }) : r;
  }
  async authorize(grant: Grant): Promise<RpcResult<ResolvedAccess & FilesSummary>> {
    const r = await this.resolve(grant);
    return r.ok ? ok({ ...r.value, ...this.summary() }) : r;
  }
  async getPublicMeta(caller: Caller): Promise<RpcResult<PublicItemMeta>> {
    const r = await this.need(caller, {});
    if (!r.ok) return r;
    const m = this.meta!;
    return ok({
      id: m.id,
      title: m.title,
      ...(m.icon && { icon: m.icon }),
      tags: m.tags,
      linkAccess: m.linkAccess,
      textRev: m.textRev,
      dataRev: m.dataRev,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      ...this.summary(),
      role: r.value.role,
      files: [...this.files.values()],
    });
  }
  async delete(caller: Caller): Promise<RpcResult<{ deletingAt: string }>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    this.meta!.deletingAt = new Date().toISOString();
    this.meta!.accessVersion++;
    return ok({ deletingAt: this.meta!.deletingAt });
  }
  async listHistory(caller: Caller): Promise<RpcResult<HistoryEntry[]>> {
    const r = await this.need(caller, { owner: true });
    return r.ok ? ok([]) : r;
  }
  async restore(caller: Caller, _historyId: string): Promise<RpcResult<{ textRev: number; dataRev: number }>> {
    const r = await this.need(caller, { owner: true, write: true });
    return r.ok ? err("not_found", "no such history entry") : r;
  }
  async getData(caller: Caller, pointer: string): Promise<RpcResult<{ value: Json; dataRev: number }>> {
    const r = await this.need(caller, {});
    if (!r.ok) return r;
    let cur: Json | undefined = this.data;
    for (const t of parsePointer(pointer)) {
      cur = cur !== null && typeof cur === "object" ? (cur as Record<string, Json>)[t] : undefined;
    }
    return cur === undefined ? err("not_found", "nothing at pointer") : ok({ value: cur, dataRev: this.meta!.dataRev });
  }
  async writeData(caller: Caller, write: DataWrite): Promise<RpcResult<DataWriteResult>> {
    const r = await this.need(caller, { write: true });
    if (!r.ok) return r;
    if (write.ifRev !== undefined && write.ifRev !== this.meta!.dataRev) return err("conflict", "stale");
    const op = write.op;
    const toks = parsePointer(op.path);
    if (toks.length === 0) {
      if (op.op === "set") this.data = op.value;
    } else {
      let cur = this.data as Record<string, Json>;
      for (const t of toks.slice(0, -1)) cur = (cur[t] ??= {}) as Record<string, Json>;
      const last = toks[toks.length - 1]!;
      if (op.op === "del") delete cur[last];
      else if (op.op === "set" || op.op === "merge") cur[last] = op.value;
    }
    return ok({ dataRev: ++this.meta!.dataRev });
  }
  async getText(caller: Caller): Promise<RpcResult<{ text: string; textRev: number }>> {
    const r = await this.need(caller, {});
    return r.ok ? ok({ text: this.text, textRev: this.meta!.textRev }) : r;
  }
  async putText(caller: Caller, input: { text: string; ifRev: number }): Promise<RpcResult<{ textRev: number }>> {
    const r = await this.need(caller, { write: true });
    if (!r.ok) return r;
    if (input.ifRev !== this.meta!.textRev) return err("conflict", "stale");
    this.text = input.text;
    return ok({ textRev: ++this.meta!.textRev });
  }
  async patchText(caller: Caller, input: { oldText: string; newText: string }): Promise<RpcResult<{ textRev: number }>> {
    const r = await this.need(caller, { write: true });
    if (!r.ok) return r;
    const i = this.text.indexOf(input.oldText);
    if (i < 0 || this.text.indexOf(input.oldText, i + 1) >= 0) return err("conflict", "not exactly once");
    this.text = this.text.slice(0, i) + input.newText + this.text.slice(i + input.oldText.length);
    return ok({ textRev: ++this.meta!.textRev });
  }
  async listFiles(caller: Caller): Promise<RpcResult<FileEntry[]>> {
    const r = await this.need(caller, {});
    return r.ok ? ok([...this.files.values()]) : r;
  }
  async checkFileUpload(caller: Caller, input: { path: string; size: number | null }): Promise<RpcResult<{ ok: true }>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    if (input.size !== null && input.size > LIMITS.fileBytes) return err("too_large", "file too large");
    return ok({ ok: true });
  }
  async putFile(caller: Caller, entry: FileEntry): Promise<RpcResult<FilesSummary>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    this.files.set(entry.path, entry);
    Object.assign(this.meta!, this.summary());
    return ok(this.summary());
  }
  async deleteFile(caller: Caller, path: string): Promise<RpcResult<FilesSummary>> {
    const r = await this.need(caller, { owner: true, write: true });
    if (!r.ok) return r;
    if (!this.files.delete(path)) return err("not_found", "no such file");
    Object.assign(this.meta!, this.summary());
    return ok(this.summary());
  }

  /** The facade, minus sockets. Echoes the context it got in `x-fake-context` so tests can inspect it. */
  async fetch(request: Request): Promise<Response> {
    const ctx = getItemFetchContext(request);
    if (!ctx) return errorResponse("bad_request", "no context");
    const echo = { "x-fake-context": JSON.stringify(ctx) };
    const fail = (e: { code: Parameters<typeof errorResponse>[0]; message: string }) =>
      errorResponse(e.code, e.message, { headers: echo });
    const { caller, target } = ctx;
    const m = request.method;
    switch (target.kind) {
      case "meta": {
        const r = await this.getPublicMeta(caller);
        return r.ok ? Response.json(r.value, { headers: echo }) : fail(r.error);
      }
      case "data": {
        if (m === "GET" || m === "HEAD") {
          const r = await this.getData(caller, target.pointer);
          return r.ok ? Response.json(r.value.value, { headers: { ...echo, ETag: dataEtag(r.value.dataRev) } }) : fail(r.error);
        }
        const value = m === "DELETE" ? null : ((await request.json()) as Json);
        const ifRev = parseIfMatch(request.headers.get("If-Match"), "d");
        const r = await this.writeData(caller, {
          op: m === "DELETE" ? { op: "del", path: target.pointer } : { op: m === "PATCH" ? "merge" : "set", path: target.pointer, value },
          ...(typeof ifRev === "number" ? { ifRev } : {}),
        });
        return r.ok ? Response.json(r.value, { headers: { ...echo, ETag: dataEtag(r.value.dataRev) } }) : fail(r.error);
      }
      case "text": {
        if (m === "PUT") {
          const ifRev = parseIfMatch(request.headers.get("If-Match"), "t");
          if (typeof ifRev !== "number") return fail({ code: "precondition_required", message: "If-Match required" });
          const r = await this.putText(caller, { text: await request.text(), ifRev });
          return r.ok ? Response.json(r.value, { headers: echo }) : fail(r.error);
        }
        const r = await this.getText(caller);
        return r.ok
          ? new Response(r.value.text, { headers: { ...echo, "Content-Type": "text/markdown; charset=utf-8", ETag: textEtag(r.value.textRev) } })
          : fail(r.error);
      }
      case "text_patch": {
        const r = await this.patchText(caller, (await request.json()) as { oldText: string; newText: string });
        return r.ok ? Response.json(r.value, { headers: echo }) : fail(r.error);
      }
      case "ws":
      case "yjs": {
        const r = await this.resolve(caller.grant);
        if (!r.ok) return fail(r.error);
        return errorResponse("not_implemented", "the fake has no sockets", { headers: echo });
      }
    }
  }

  /** Test helper: what role a grant gets. */
  async roleOf(grant: Grant): Promise<Role | null> {
    const r = await this.resolve(grant);
    return r.ok ? r.value.role : null;
  }
}
