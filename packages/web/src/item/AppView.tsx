import "./app-view.css";

export type ItemView = "Document" | "App" | "Split";

export function ViewSwitch({ view, onChange }: { view: ItemView; onChange: (next: ItemView) => void }) {
  return (
    <div class="tabs view-switch" role="group" aria-label="Item view">
      {(["Document", "App", "Split"] as const).map((mode) => (
        <button type="button" aria-pressed={view === mode} onClick={() => onChange(mode)}>{mode}</button>
      ))}
    </div>
  );
}

// Only mount on demand, with the item's authorized capability root. Match the
// artifact response sandbox (headers.ts); the SDK runs inside the opaque frame.
export function ArtifactFrame({ root, title }: { root: string; title: string }) {
  return (
    <iframe
      class="artifact-frame"
      title={title}
      src={root}
      sandbox="allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
    />
  );
}
