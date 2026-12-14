// Pin or TTL, and tags.

import type { OwnerItemMeta } from "@goop/shared";
import { useState } from "preact/hooks";
import { Api } from "../lib/api";
import { longDate, shortUntil } from "../lib/format";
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
          <button type="button" class={`chip${meta.pinned ? " on" : ""}`} data-label="Forever" onClick={() => patch({ pinned: true, ttl: null })}>
            Forever
          </button>
          {TTLS.map((ttl) => (
            <button type="button" class="chip" data-label={ttl} onClick={() => patch({ pinned: false, ttl })}>
              {ttl}
            </button>
          ))}
        </div>
      </div>
      {!meta.pinned && (
        <p class="muted details-hint">
          {meta.expiresAt ? `Expires in ${shortUntil(meta.expiresAt)}, ${longDate(meta.expiresAt)}.` : "Doesn't expire."}
        </p>
      )}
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
