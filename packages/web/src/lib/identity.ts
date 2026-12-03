// Who this tab is in awareness and presence: the owner, with a per-tab
// nickname so two tabs (or two devices) can tell their cursors apart.

export const PALETTE_SIZE = 8;

const NAMES = [
  "Otter", "Heron", "Badger", "Puffin", "Newt", "Lynx", "Wombat", "Gecko", "Marmot", "Ibis", "Quokka", "Tapir",
  "Okapi", "Narwhal", "Axolotl", "Capybara", "Pangolin", "Dingo", "Walrus", "Alpaca", "Toucan", "Lemur", "Moose", "Yak",
];

export type Identity = { name: string; color: number };

let me: Identity | null = null;

/** Picked once per page load. */
export function identity(): Identity {
  if (!me) {
    const i = Math.floor(Math.random() * NAMES.length);
    me = { name: NAMES[i] ?? "Otter", color: Math.floor(Math.random() * PALETTE_SIZE) };
  }
  return me;
}
