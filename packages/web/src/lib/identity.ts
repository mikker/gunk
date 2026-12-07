// Who this tab is in awareness and presence. A signed-in user is their name,
// in a colour from their uid (PLAN-AUTH §4.4). The legacy owner, alone on a
// server from before users, gets a per-tab nickname so two tabs (or two
// devices) can tell their cursors apart.

import { hueIndex } from "./format";
import { getMe } from "./me";

export const PALETTE_SIZE = 8;

const NAMES = [
  "Otter", "Heron", "Badger", "Puffin", "Newt", "Lynx", "Wombat", "Gecko", "Marmot", "Ibis", "Quokka", "Tapir",
  "Okapi", "Narwhal", "Axolotl", "Capybara", "Pangolin", "Dingo", "Walrus", "Alpaca", "Toucan", "Lemur", "Moose", "Yak",
];

export type Identity = { name: string; color: number };

let nickname: Identity | null = null;

export function identity(): Identity {
  const me = getMe();
  if (me && !me.legacy && me.uid) return { name: me.name, color: hueIndex(me.uid, PALETTE_SIZE) };
  if (!nickname) {
    const i = Math.floor(Math.random() * NAMES.length);
    nickname = { name: NAMES[i] ?? "Otter", color: Math.floor(Math.random() * PALETTE_SIZE) };
  }
  return nickname;
}
