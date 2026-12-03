// Live Markdown preview of the Yjs body, sanitized (PLAN §4.5).

import { useEffect, useMemo, useState } from "preact/hooks";
import { renderMarkdown } from "../lib/markdown";
import type { ItemSession } from "./session";

export function Preview({ session, root }: { session: ItemSession; root: string | null }) {
  const [text, setText] = useState(() => session.text.toString());

  useEffect(() => {
    let frame = 0;
    const onChange = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setText(session.text.toString());
      });
    };
    session.text.observe(onChange);
    onChange();
    return () => {
      session.text.unobserve(onChange);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [session]);

  // Parsing and sanitizing is the costly part: only redo it when the text or root changes.
  const html = useMemo(() => renderMarkdown(text, root), [text, root]);
  return text.trim() ? (
    <article class="prose" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <p class="muted pad">Nothing to preview yet.</p>
  );
}
