// Pin or TTL, and tags.

import type { OwnerItemMeta } from "@toilet/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { shortUntil } from "../lib/format";
import { Button, toastError } from "../ui/kit";

const TTLS = ["1h", "1d", "7d", "30d"];

export function DetailsPanel({ meta, onChange }: { meta: OwnerItemMeta; onChange: (m: OwnerItemMeta) => void }) {
  const [tags, setTags] = useState(meta.tags.join(", "));

  const patch = async (p: Parameters<typeof Api.patch>[1]) => {
    try {
      onChange((await Api.patch(meta.id, p)).item);
    } catch (e) {
      toastError(e);
    }
  };

  const saveTags = () => {
    const next = [...new Set(tags.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
    if (next.join(",") !== meta.tags.join(",")) void patch({ tags: next });
  };

  return (
    <div class="details">
      <div class="details-row">
        <span>Keep</span>
        <div class="chips">
          <button type="button" class={`chip${meta.pinned ? " on" : ""}`} onClick={() => patch({ pinned: true, ttl: null })}>
            Pinned
          </button>
          {TTLS.map((ttl) => (
            <button type="button" class="chip" onClick={() => patch({ pinned: false, ttl })}>
              {ttl}
            </button>
          ))}
        </div>
      </div>
      <p class="muted details-hint">
        {meta.pinned
          ? "Pinned: kept until you delete it."
          : meta.expiresAt
            ? `Expires in ${shortUntil(meta.expiresAt)} (${new Date(meta.expiresAt).toLocaleString()}).`
            : "No expiry set."}
      </p>
      <label class="details-row">
        <span>Tags</span>
        <input
          value={tags}
          placeholder="ideas, drafts"
          onInput={(e) => setTags(e.currentTarget.value)}
          onBlur={saveTags}
          onKeyDown={(e) => e.key === "Enter" && saveTags()}
        />
      </label>
      {meta.expiresAt && !meta.pinned && (
        <Button variant="ghost" onClick={() => patch({ ttl: null })}>
          Clear expiry
        </Button>
      )}
    </div>
  );
}
