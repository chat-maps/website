// The maps you changed last, offered on a new map: plain /map opens a new map,
// not the one changed last (often a throwaway), so the others are a click away.

import { changedAgo } from "./mapstore.js";

export const RECENT_MAPS = 4;

/**
 * Rows for the maps in `list` (store.list(): most recently changed first), as
 * the maps list shows them: a title and "area · changed …".
 * @param {import("./mapstore.js").MapMeta[]} list
 * @returns {{ id: string, title: string, sub: string }[]}
 */
export function mapRows(list, { now = Date.now(), max = Infinity } = {}) {
  return list.slice(0, max).map((m) => ({
    id: m.id,
    title: m.title || "Untitled map",
    sub: [m.area, `changed ${changedAgo(m.updated, now)}`].filter(Boolean).join(" · "),
  }));
}
