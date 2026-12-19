// Add to Home Screen: the app's URL to open and add from the browser. The
// private one is its relaunch page (shared relaunch.ts), which never expires: it
// opens the app under a fresh capability for whoever signs in with access. The
// share link, if there is one, works as long as sharing does.

import { type OwnerItemMeta, relaunchPath } from "@gunk/shared";
import { useState } from "preact/hooks";
import { linkUrl } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { Button, Segmented, toast } from "../ui/kit";

export function InstallPanel({ meta, write }: { meta: OwnerItemMeta; write: boolean }) {
  const shared = linkUrl(write && meta.editToken ? meta.editToken : meta.viewToken);
  const [use, setUse] = useState<"private" | "shared">("private");
  const url = use === "shared" && shared ? shared : location.origin + relaunchPath(meta.id);
  return (
    <div class="share install">
      <h3>Add to Home Screen</h3>
      {shared && (
        <Segmented
          label="Link"
          value={use}
          onChange={setUse}
          options={[
            { value: "private", label: "Private" },
            { value: "shared", label: "Share link" },
          ]}
        />
      )}
      <p class="muted share-hint">
        {use === "shared" && shared ? "Works while the link is shared." : "Asks you to sign in when needed."}
      </p>
      <div class="install-actions">
        <a class="btn btn-primary" href={url} target="_blank" rel="noopener">
          Open app
        </a>
        <Button
          variant="ghost"
          icon="link"
          onClick={async () => toast((await copyText(url)) ? "Link copied" : "Couldn't copy the link.", "info")}
        >
          Copy link
        </Button>
      </div>
      <p class="muted share-hint">Then Share → Add to Home Screen.</p>
    </div>
  );
}
