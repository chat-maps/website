// Rows for the list of your maps (☰ → Your maps), newest first or by place, and
// for the few changed last, offered on a new map: plain /map opens a new map,
// not the one changed last (often a throwaway), so the others are a click away.

import { changedAgo } from "./mapstore.js";

export const RECENT_MAPS = 4;

/**
 * Rows for the maps in `list` (store.list(): most recently changed first), as
 * the maps list shows them: a title and "area · changed …".
 * @param {import("./mapstore.js").MapMeta[]} list
 * @returns {{ id: string, title: string, sub: string, thumb: string|null }[]}
 */
export function mapRows(list, { now = Date.now(), max = Infinity } = {}) {
  return list.slice(0, max).map((m) => ({
    id: m.id,
    title: m.title || "Untitled map",
    sub: [m.area, `changed ${changedAgo(m.updated, now)}`].filter(Boolean).join(" · "),
    thumb: m.thumb || null,
  }));
}

const NO_PLACE = "No place named";

/**
 * The region a map is in, from its first named place: the last two of its
 * name and context, so "Waterloo · Ontario, Canada" is in "Ontario, Canada",
 * British Columbia (context "Canada") in "British Columbia, Canada", and
 * France in "France". Sorted by country, then region.
 * @param {{ name: string, context?: string }[]} where
 * @returns {{ label: string, key: string } | null}
 */
export function regionOf(where = []) {
  const p = where[0];
  if (!p) return null;
  const parts = [p.name, ...(p.context ? p.context.split(/,\s*/) : [])].filter(Boolean);
  const two = parts.slice(-2);
  return { label: two.join(", "), key: [...two].reverse().join("\u0000").toLowerCase() };
}

/**
 * The maps grouped by region (regionOf), regions by country then name; in a
 * region, by place name, then newest first. Maps with no named place last.
 * @param {import("./mapstore.js").MapMeta[]} list  newest first
 * @returns {{ label: string, maps: import("./mapstore.js").MapMeta[] }[]}
 */
export function byPlace(list) {
  const groups = new Map();
  for (const m of list) {
    const r = regionOf(m.where);
    const key = r ? r.key : "\uffff";
    if (!groups.has(key)) groups.set(key, { key, label: r ? r.label : NO_PLACE, maps: [] });
    groups.get(key).maps.push(m);
  }
  const placeName = (m) => (m.where?.[0]?.name || "").toLowerCase();
  const out = [...groups.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  // (A stable sort: the same place keeps the list's newest first.)
  for (const g of out) g.maps.sort((a, b) => placeName(a).localeCompare(placeName(b)));
  return out.map(({ label, maps }) => ({ label, maps }));
}

// Lower case, without accents: "Île" → "ile".
const fold = (t) => t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/**
 * The maps matching what's typed, as generously as can be: every word typed
 * is somewhere (case, accents and word order aside; parts of words count) in
 * the map's title, its area, or its places' names and regions.
 * @param {import("./mapstore.js").MapMeta[]} list
 * @param {string} query
 */
export function filterMaps(list, query) {
  const words = fold(query).split(/[\s,·+]+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((m) => {
    const text = fold([m.title, m.area, ...(m.where || []).flatMap((p) => [p.name, p.context])].filter(Boolean).join(" "));
    return words.every((w) => text.includes(w));
  });
}
