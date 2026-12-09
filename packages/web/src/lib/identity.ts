// Who this tab is in awareness and presence. A signed-in user is their name,
// coloured by their uid (PLAN-AUTH §4.4), the one colour key for avatars and
// cursors alike (colorOf). Without one (a team token), a per-tab nickname.

import { hueIndex } from "./format";
import { getMe } from "./me";

export const PALETTE_SIZE = 8;

/** The palette colour (`tc<n>`) of a person: by their uid, or whatever stands in for one. */
export function colorOf(id: string): number {
  return hueIndex(id, PALETTE_SIZE);
}

const NAMES = [
  "Otter", "Heron", "Badger", "Puffin", "Newt", "Lynx", "Wombat", "Gecko", "Marmot", "Ibis", "Quokka", "Tapir",
  "Okapi", "Narwhal", "Axolotl", "Capybara", "Pangolin", "Dingo", "Walrus", "Alpaca", "Toucan", "Lemur", "Moose", "Yak",
];

/** `id` is the colour key: the uid, or the nickname's own. */
export type Identity = { id: string; name: string; color: number };

let nickname: Identity | null = null;

export function identity(): Identity {
  const me = getMe();
  if (me?.uid) return { id: me.uid, name: me.name, color: colorOf(me.uid) };
  if (!nickname) {
    const name = NAMES[Math.floor(Math.random() * NAMES.length)] ?? "Otter";
    const id = `tab:${name}:${Math.random().toString(36).slice(2)}`;
    nickname = { id, name, color: colorOf(id) };
  }
  return nickname;
}
