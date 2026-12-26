// SPDX-License-Identifier: AGPL-3.0-only
// Head columns (#333): a tile's head (js/goblin/themes.js headOf), sliced by key. A
// query over a big box reads, for the keys its filter looks at, each tile's values
// of them, rather than every tile's whole head.
//
// A key's entries for a tile: [value, type bits, theme bits], the bits of the records
// with that value: value a string, true for "some value, not kept" (a key a probe
// strips), or null for "without the key". A tile with no entries for a key has none
// of it: all its records are without it. And, where they differ, two more: the type
// and theme bits of those of them that may have a name ([value, types, themes,
// named types, named themes]), as a filter for named things (name=*) reads beside
// another key: a head keeps no names, only whether a probe's records may have one.

/** A block of a columns.N.pack, gunzipped: its lines, [key, tile, entries (or the huge
 *  shapes')]. In binary (#551, goblin-rs columns encode_block,
 *  which says how). */
export function decodeBlock(bytes) {
  const dec = new TextDecoder();
  let p = 0;
  const uv = () => { let v = 0, m = 1, b; do { b = bytes[p++]; v += (b & 127) * m; m *= 128; } while (b >= 128); return v; };
  const str = () => { const n = uv(); const s = dec.decode(bytes.subarray(p, p + n)); p += n; return s; };
  const out = [];
  while (p < bytes.length) {
    const key = str();
    const strings = new Array(uv());
    for (let i = 0; i < strings.length; i++) strings[i] = str();
    let tile = 0;
    for (let n = uv(); n > 0; n--) {
      const d = uv(), how = d % 4;
      tile += (d - how) / 4;
      let v;
      if (how === 0) {
        v = new Array(uv());
        for (let i = 0; i < v.length; i++) {
          const s = uv(), tn = uv(), th = uv();
          const e = [s === 0 ? null : s === 1 ? true : strings[s - 2], Math.floor(tn / 2), th];
          if (tn % 2) e.push(uv(), uv());
          v[i] = e;
        }
      } else if (how === 3) {
        v = new Array(uv());
        const sv = () => { const n = uv(); return n % 2 ? -(n + 1) / 2 : n / 2; };
        for (let i = 0; i < v.length; i++) {
          const type = "nwr"[uv()], id = uv(), kind = uv();
          const e = [type, id, strings[kind >> 1], uv(), uv(), {}];
          for (let n = uv(); n > 0; n--) { const k = strings[uv()]; e[5][k] = strings[uv()]; }
          e.push(kind & 1 ? [sv() / 1e5, sv() / 1e5, sv() / 1e5, sv() / 1e5] : null);
          v[i] = e;
        }
      } else v = JSON.parse(str());
      out.push([key, tile, v]);
    }
  }
  return out;
}

// The column of the tiles' huge shapes (a head's "big"): no OSM key.
export const BIG = "\u0000big";

const TYPE_BITS = [[1, "node"], [2, "way"], [4, "relation"]];

/** A head's columns: key -> its entries ([value, types, themes(, named types, named
 *  themes)], as above). One pass over the probes: a key's "without it" is from the
 *  probes' groups (by types, themes and a name) it isn't in every probe of. */
export function columnsOf(head) {
  const groups = new Map(); // "types,themes,named" -> [types, themes, named, probes]
  const cols = new Map(); // key -> { values: Map value -> entry, in: Map group -> probes with the key }
  const add = (c, v, types, themes, named) => {
    let e = c.values.get(v);
    if (!e) c.values.set(v, (e = [v, 0, 0, 0, 0]));
    e[1] |= types; e[2] |= themes;
    if (named) { e[3] |= types; e[4] |= themes; }
  };
  for (const [kept, stripped, types, themes] of head.probes) {
    const named = "name" in kept || stripped.includes("name");
    const g = `${types},${themes},${named}`;
    let group = groups.get(g);
    if (!group) groups.set(g, (group = [types, themes, named, 0]));
    group[3]++;
    const col = (k) => {
      let c = cols.get(k);
      if (!c) cols.set(k, (c = { values: new Map(), in: new Map() }));
      c.in.set(g, (c.in.get(g) || 0) + 1);
      return c;
    };
    for (const k in kept) add(col(k), kept[k], types, themes, named);
    // (Stripped from some of the probe's records: maybe a value, maybe none.)
    for (const k of stripped) { const c = col(k); add(c, true, types, themes, named); add(c, null, types, themes, named); }
  }
  const out = new Map();
  for (const [k, c] of cols) {
    for (const [g, [types, themes, named, probes]] of groups) if ((c.in.get(g) || 0) < probes) add(c, null, types, themes, named);
    out.set(k, [...c.values.values()].map((e) => (e[3] === e[1] && e[4] === e[2] ? e.slice(0, 3) : e)));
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
  // (name: from the other keys' named bits, last, and only where its own column, if read, says
  // some may have one: alone, there are no others' to say, and it was every theme.)
  const named = keys.includes("name");
  keys = [...keys.filter((k) => k !== "name"), ...(named ? ["name"] : [])];
  const lists = [];
  for (const k of keys) {
    if (k === "name") break;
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
  const walk = (i, types, themes, ntypes, nthemes) => {
    if (!types || !themes || (need & themes) === themes || calls > MAX_CALLS) return;
    if (i < lists.length) {
      // (Index loops, not destructuring: a planet-wide query walks millions of entries, #842.)
      const list = lists[i];
      for (let j = 0; j < list.length; j++) {
        const e = list[j], ty = e[1], th = e[2];
        values[i] = e[0];
        walk(i + 1, types & ty, themes & th, ntypes & (e[3] === undefined ? ty : e[3]), nthemes & (e[4] === undefined ? th : e[4]));
      }
      return;
    }
    if (named && i === lists.length) {
      // With a name (of some value), those of them that may have one; without, any.
      values[i] = true; walk(i + 1, ntypes, nthemes, ntypes, nthemes);
      values[i] = null; walk(i + 1, types, themes, ntypes, nthemes);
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
  const own = named ? entriesOf("name") : undefined;
  const mayBe = (i) => (own ? own.reduce((m, e) => (e[0] === null ? m : m | e[i]), 0) : all[i - 1]);
  walk(0, all[0], all[1], mayBe(1), mayBe(2));
  if (listed || calls > MAX_CALLS) return null;
  if (missing.size) return { missing: [...missing] };
  return { need };
}
