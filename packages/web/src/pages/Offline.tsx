import { Button } from "../ui/kit";
import { Logo } from "../ui/icons";

/** The installed app opened without a network: the shell is cached, the items aren't. */
export function Offline({ onRetry }: { onRetry: () => void }) {
  return (
    <main class="empty empty-page">
      <Logo size={48} />
      <h1>You're offline</h1>
      <Button onClick={onRetry}>Try again</Button>
    </main>
  );
}
