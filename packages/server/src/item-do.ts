// ItemDO: one per item (PLAN §3.1). STUB: Lane B implements it against ItemDORpc.

import { DurableObject } from "cloudflare:workers";
import type {
  CapabilityRole,
  Caller,
  CreateItemInput,
  DataWrite,
  DataWriteResult,
  FileEntry,
  FilesSummary,
  Grant,
  HistoryEntry,
  ItemDORpc,
  ItemSnapshot,
  Json,
  MetaPatch,
  OwnerItemMeta,
  PublicItemMeta,
  ResolvedAccess,
  RpcResult,
  ShareInput,
  ShareTokens,
} from "@toilet/shared";
import type { Env } from "./env";

function notImplemented(method: string): never {
  throw new Error(`ItemDO.${method}: not implemented`);
}

export class ItemDO extends DurableObject<Env> implements ItemDORpc {
  async create(_input: CreateItemInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    notImplemented("create");
  }
  async getMeta(_caller: Caller): Promise<RpcResult<OwnerItemMeta>> {
    notImplemented("getMeta");
  }
  async getItem(_caller: Caller, _opts: { body: boolean; data: boolean }): Promise<RpcResult<ItemSnapshot>> {
    notImplemented("getItem");
  }
  async patchMeta(_caller: Caller, _patch: MetaPatch): Promise<RpcResult<OwnerItemMeta>> {
    notImplemented("patchMeta");
  }
  async share(_caller: Caller, _input: ShareInput): Promise<RpcResult<{ meta: OwnerItemMeta; tokens: ShareTokens }>> {
    notImplemented("share");
  }
  async openCapability(_caller: Caller, _role: CapabilityRole): Promise<RpcResult<{ accessVersion: number }>> {
    notImplemented("openCapability");
  }
  async authorize(_grant: Grant): Promise<RpcResult<ResolvedAccess & FilesSummary>> {
    notImplemented("authorize");
  }
  async getPublicMeta(_caller: Caller): Promise<RpcResult<PublicItemMeta>> {
    notImplemented("getPublicMeta");
  }
  async delete(_caller: Caller): Promise<RpcResult<{ deletingAt: string }>> {
    notImplemented("delete");
  }
  async listHistory(_caller: Caller): Promise<RpcResult<HistoryEntry[]>> {
    notImplemented("listHistory");
  }
  async restore(_caller: Caller, _historyId: string): Promise<RpcResult<{ textRev: number; dataRev: number }>> {
    notImplemented("restore");
  }
  async getData(_caller: Caller, _pointer: string): Promise<RpcResult<{ value: Json; dataRev: number }>> {
    notImplemented("getData");
  }
  async writeData(_caller: Caller, _write: DataWrite): Promise<RpcResult<DataWriteResult>> {
    notImplemented("writeData");
  }
  async getText(_caller: Caller): Promise<RpcResult<{ text: string; textRev: number }>> {
    notImplemented("getText");
  }
  async putText(_caller: Caller, _input: { text: string; ifRev: number }): Promise<RpcResult<{ textRev: number }>> {
    notImplemented("putText");
  }
  async patchText(_caller: Caller, _input: { oldText: string; newText: string }): Promise<RpcResult<{ textRev: number }>> {
    notImplemented("patchText");
  }
  async listFiles(_caller: Caller): Promise<RpcResult<FileEntry[]>> {
    notImplemented("listFiles");
  }
  async checkFileUpload(_caller: Caller, _input: { path: string; size: number | null }): Promise<RpcResult<{ ok: true }>> {
    notImplemented("checkFileUpload");
  }
  async putFile(_caller: Caller, _entry: FileEntry): Promise<RpcResult<FilesSummary>> {
    notImplemented("putFile");
  }
  async deleteFile(_caller: Caller, _path: string): Promise<RpcResult<FilesSummary>> {
    notImplemented("deleteFile");
  }
  override async fetch(_request: Request): Promise<Response> {
    notImplemented("fetch");
  }
}
