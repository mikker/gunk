import { linkClick } from "../lib/router";
import { Logo } from "../ui/icons";

export function Missing({ what = "page" }: { what?: string }) {
  return (
    <main class="empty empty-page">
      <Logo size={48} />
      <h1>This {what} is gone</h1>
      <p class="muted">It was deleted, it expired, or the link is wrong.</p>
      <a href="/_/" onClick={(e) => linkClick(e, "/")}>
        All items
      </a>
    </main>
  );
}
