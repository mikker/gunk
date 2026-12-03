import { linkClick } from "../lib/router";
import { Logo } from "../ui/icons";

export function Missing({ what = "page" }: { what?: string }) {
  return (
    <main class="empty-page">
      <Logo size={48} />
      <h1>This {what} has been flushed</h1>
      <p class="muted">Or it never existed. Either way, it's not here.</p>
      <a href="/_/" onClick={(e) => linkClick(e, "/")}>
        Back to the store
      </a>
    </main>
  );
}
