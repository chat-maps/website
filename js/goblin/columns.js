// SPDX-License-Identifier: AGPL-3.0-only
// Head columns (#333): a tile's head (js/goblin/themes.js headOf), sliced by key. A
// query over a big box reads, for the keys its filter looks at, each tile's values
// of them, rather than every tile's whole head.
//
// A key's entries for a tile: [value, type bits, theme bits], the bits of the records
// with that value: value a string, true for "some value, not kept" (a key a probe
// strips), or null for "without the key". A tile with no entries for a key has none
// of it: all its records are without it.

// The column of the tiles' huge shapes (a head's "big"): no OSM key.
export const BIG = "\u0000big";

const TYPE_BITS = [[1, "node"], [2, "way"], [4, "relation"]];

/** A head's columns: key -> its entries ([value, types, themes], as above). */
export function columnsOf(head) {
  const keys = new Set();
  for (const [kept, stripped] of head.probes) {
    for (const k in kept) keys.add(k);
    for (const k of stripped) keys.add(k);
  }
  const out = new Map();
  for (const k of keys) {
    const byValue = new Map();
    const add = (v, types, themes) => {
      const e = byValue.get(v);
      if (e) { e[1] |= types; e[2] |= themes; } else byValue.set(v, [v, types, themes]);
    };
    for (const [kept, stripped, types, themes] of head.probes) {
      if (k in kept) add(kept[k], types, themes);
      else if (stripped.includes(k)) {
        // (Stripped from some of the probe's records: maybe a value, maybe none.)
        add(true, types, themes);
        add(null, types, themes);
      } else add(null, types, themes);
    }
    out.set(k, [...byValue.values()]);
  }
  return out;
}

// The filter's calls for a tile, at most: past that, it reads its head instead.
export const MAX_CALLS = 20000;

/** The theme bits a filter needs from a tile, from its columns: `entriesOf(key)` gives
 *  the tile's entries for a key, or undefined if the key's column isn't read yet; `all`
 *  is [types, themes] of all its records (for a key it has none of). Returns
 *  { need }, { missing: keys the filter read whose columns aren't read }, or null:
 *  the head must answer (the filter listed a record's keys, or took too many calls).
 *  Never less than the head would need: a record's values are one combination, and
 *  its theme and type are in each of their entries. */
export function needFromColumns(filter, entriesOf, all, keys) {
  const lists = [];
  for (const k of keys) {
    const e = entriesOf(k);
    if (e === undefined) return { missing: [k] };
    lists.push(e.length ? e : [[null, all[0], all[1]]]);
  }
  const at = new Map(keys.map((k, i) => [k, i]));
  const values = new Array(keys.length);
  const missing = new Set();
  let unsure = false, listed = false, calls = 0;
  const tags = new Proxy({}, {
    get: (_, k) => {
      if (typeof k !== "string") return undefined;
      const i = at.get(k);
      if (i === undefined) { missing.add(k); return undefined; }
      if (values[i] === true) { unsure = true; return undefined; }
      return values[i] ?? undefined;
    },
    has: (_, k) => {
      const i = at.get(k);
      if (i === undefined) { missing.add(k); return false; }
      if (values[i] === true) { unsure = true; return true; }
      return values[i] !== null;
    },
    ownKeys: () => { listed = true; return []; },
    getOwnPropertyDescriptor: () => { listed = true; return undefined; },
  });
  let need = 0;
  const walk = (i, types, themes) => {
    if (!types || !themes || (need & themes) === themes || calls > MAX_CALLS) return;
    if (i < lists.length) {
      for (const [v, ty, th] of lists[i]) { values[i] = v; walk(i + 1, types & ty, themes & th); }
      return;
    }
    for (const [bit, type] of TYPE_BITS) {
      if (!(types & bit)) continue;
      unsure = false;
      calls++;
      let hit;
      try { hit = filter(tags, type, undefined); } catch { hit = true; }
      if (hit || unsure) { need |= themes; break; }
    }
  };
  walk(0, all[0], all[1]);
  if (listed || calls > MAX_CALLS) return null;
  if (missing.size) return { missing: [...missing] };
  return { need };
}
