import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./icons";
import { Button, Segmented, toastError } from "./kit";
import { Popover } from "./Popover";
import { iconImage, isIconImage, singleEmoji } from "./documentIconData";
import "./DocumentIcon.css";

export type DocumentIcon = { kind: "phosphor" | "emoji" | "image"; value: string };
type Props = { icon?: DocumentIcon | null; hasIndexHtml?: boolean };
type Glyphs = Map<string, string>;
let cached: Glyphs | undefined;

function useGlyphs(enabled: boolean) {
  const [glyphs, setGlyphs] = useState<Glyphs | null | undefined>(cached);
  useEffect(() => {
    if (!enabled || glyphs) return;
    let active = true;
    import("./phosphor").then(({ glyphs }) => {
      cached = glyphs;
      if (active) setGlyphs(glyphs);
    }, () => { if (active) setGlyphs(null); });
    return () => { active = false; };
  }, [enabled]);
  return glyphs;
}

export function DocumentIconView({ icon, size, hasIndexHtml }: Props & { size: number }) {
  const glyphs = useGlyphs(icon?.kind === "phosphor");
  const [broken, setBroken] = useState<string>();
  if (icon?.kind === "image" && isIconImage(icon.value) && broken !== icon.value) {
    return <img class="icon doc-picture" width={size} height={size} alt="" src={icon.value} onError={() => setBroken(icon.value)} />;
  }
  const glyph = icon?.kind === "phosphor" ? glyphs?.get(icon.value) :
    icon?.kind === "emoji" && singleEmoji(icon.value) ? icon.value : null;
  if (!glyph) return <Icon name={hasIndexHtml ? "app" : "doc"} size={size} />;
  return <span class={`icon doc-glyph ${icon?.kind}`} style={{ fontSize: size }} aria-hidden="true">{glyph}</span>;
}

const emoji = `⭐️ 💡 🔥 ❤️ ✅ 📌 🚀 🎯
📝 📚 🗂️ 📊 📅 💬 💻 🛠️
🎨 🎵 🎬 📷 🎮 🧩 🏆 🎉
🌱 🌵 🌻 🍄 🌍 ☀️ 🌙 🌈
🐶 🐱 🦊 🐙 🐝 🐳 🦄 🦋
🍎 🍋 🥑 🍕 🍪 ☕️ 🍿 🍓
😀 🤔 😎 🥳 🤖 👻 👋 👍`.split(/\s+/);
const favorites = `file-text notebook book-open bookmark pencil-simple folder stack archive
star heart lightning lightbulb rocket planet leaf sun
calendar clock check-square list-checks chart-bar target flag push-pin
code terminal globe desktop camera music-note palette game-controller`.split(/\s+/);

function searchIcons(glyphs: Glyphs | null | undefined, query: string): string[] {
  if (!glyphs) return [];
  const term = query.trim().toLowerCase().replace(/\s+/g, "-");
  if (!term) return [...new Set([...favorites, ...glyphs.keys()])];
  return [...glyphs.keys()].filter(name => name.includes(term)).sort((a, b) => a.length - b.length);
}

function emojiChoices(query: string) {
  const value = query.trim();
  if (!value) return emoji;
  return singleEmoji(value) ? [value] : [];
}

export function DocumentIconPicker({ icon, hasIndexHtml, onChange }: Props & {
  onChange: (icon: DocumentIcon | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<"phosphor" | "emoji">("phosphor");
  const [query, setQuery] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const visible = useRef(false);
  const glyphs = useGlyphs(open && kind === "phosphor");

  function toggle(next: boolean) {
    if (next && busy) return;
    visible.current = next;
    if (next) {
      setKind(icon?.kind === "emoji" ? "emoji" : "phosphor");
      setQuery("");
      setError("");
    }
    setOpen(next);
  }

  async function save(choice: DocumentIcon | File | null) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onChange(choice instanceof File ? { kind: "image", value: await iconImage(choice) } : choice);
      toggle(false);
    } catch (e) {
      if (visible.current) setError(e instanceof Error ? e.message : "Couldn’t change the icon.");
      else toastError(e);
    } finally {
      setBusy(false);
    }
  }

  const icons = kind === "phosphor";
  const choices = !open ? [] : icons ? searchIcons(glyphs, query) : emojiChoices(query);
  const empty = glyphs === null ? "Couldn’t load icons" : glyphs ? "No matching icons" : "Loading…";
  const label = "Change document icon";
  return (
    <Popover class="doc-picker" open={open} onOpenChange={toggle} trigger={
      <Button variant="ghost" class="doc-trigger" title={label} aria-label={label} aria-busy={busy}>
        <DocumentIconView icon={icon} hasIndexHtml={hasIndexHtml} size={24} />
      </Button>
    }>
      <div class="doc-actions">
        <Segmented label="Icon type" value={kind} disabled={busy}
          options={[{ value: "phosphor", label: "Icons" }, { value: "emoji", label: "Emoji" }]}
          onChange={value => { setKind(value); setQuery(""); setError(""); }} />
        {icon && <Button variant="ghost" disabled={busy} onClick={() => save(null)}>Remove</Button>}
      </div>
      <input type="search" aria-label={icons ? "Search icons" : "Paste emoji"}
        placeholder={icons ? "Search icons" : "Paste an emoji"} value={query} disabled={busy}
        onInput={e => setQuery(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.isComposing) return;
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            const first = grid.current?.querySelector("button");
            if (e.key === "Enter") first?.click();
            else first?.focus();
          }
        }} />
      <div class="doc-options" key={kind + query} ref={grid} onKeyDown={e => {
        const step = { ArrowUp: -8, ArrowDown: 8, ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        buttons[buttons.indexOf(e.target as HTMLButtonElement) + step]?.focus();
      }}>
        {choices.length ? choices.map((value, i) => (
          <button key={value} type="button" tabIndex={i === 0 ? 0 : -1} disabled={busy}
            aria-label={value} title={value} aria-pressed={icon?.kind === kind && icon.value === value}
            class={kind} onClick={() => save({ kind, value })}>{icons ? glyphs?.get(value) : value}</button>
        )) : <span class="muted" role="status">{icons ? empty : "Enter one emoji"}</span>}
      </div>
      {error && <div role="alert">{error}</div>}
      <input hidden ref={upload} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void save(file);
        }} />
      <Button icon="upload" disabled={busy} onClick={() => upload.current?.click()}>{busy ? "Saving…" : "Upload image"}</Button>
    </Popover>
  );
}
