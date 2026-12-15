// Live Markdown preview of the Yjs body, sanitized (PLAN §4.5).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { renderMarkdown, taskOffset } from "../lib/markdown";
import type { ItemSession } from "./session";

export function Preview({ session, root, editable }: { editable: boolean; session: ItemSession; root: string | null }) {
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
  const article = useRef<HTMLElement>(null);
  const { html, key } = useMemo(() => {
    // A fresh key distinguishes renderer output from user-authored HTML.
    const key = editable ? crypto.randomUUID() : undefined;
    return { key, html: renderMarkdown(text, root, key) };
  }, [text, root, editable]);
  useLayoutEffect(() => {
    if (!key || !article.current) return;
    for (const box of article.current.querySelectorAll<HTMLInputElement>(`input[data-task^="${key}:"]`)) {
      const index = Number(box.dataset.task!.slice(key.length + 1));
      box.disabled = false;
      box.onmousedown = event => event.preventDefault();
      box.onchange = () => {
        if (!box.isConnected || !session.toggleTask?.(taskOffset(text, index, box.checked), box.checked, text)) {
          box.checked = box.defaultChecked;
        }
      };
    }
  }, [html, key, session, text]);
  return text.trim() ? (
    <article ref={article} class="prose" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <p class="muted pad">Nothing to preview yet.</p>
  );
}
