// The org's teams (GET /api/teams: everyone sees every name, A1), loaded once
// per page and shared by the switcher, the share dialog and Settings.

import type { TeamRecord } from "@goop/shared";
import { useEffect, useState } from "preact/hooks";
import { Api } from "./api";

let cache: Promise<TeamRecord[]> | null = null;
let version = 0;
const listeners = new Set<() => void>();

/** Live teams; [] when they can't be read (the next call asks again). */
export function loadTeams(): Promise<TeamRecord[]> {
  cache ??= Api.teams().then(
    (ts) => ts.filter((t) => !t.archivedAt),
    () => {
      cache = null;
      return [];
    },
  );
  return cache;
}

/** After a team is made, renamed or archived. */
export function invalidateTeams(): void {
  cache = null;
  version++;
  for (const l of listeners) l();
}

export function useTeams(): TeamRecord[] | null {
  const [teams, setTeams] = useState<TeamRecord[] | null>(null);
  const [v, setV] = useState(version);
  useEffect(() => {
    const l = () => setV(version);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    let live = true;
    void loadTeams().then((ts) => live && setTeams(ts));
    return () => {
      live = false;
    };
  }, [v]);
  return teams;
}
