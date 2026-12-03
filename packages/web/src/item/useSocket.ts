import { useEffect, useState } from "preact/hooks";
import type { JsonSocket } from "../lib/jsonws";

/** Re-renders on every change of the socket's data, peers or status. */
export function useSocket(sock: JsonSocket | null): void {
  const [, setN] = useState(0);
  useEffect(() => sock?.subscribe(() => setN((x) => x + 1)), [sock]);
}
