// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy of a goblin sidecar (#333, step 3: tools/goblin/kinds.mjs): which
// records it holds, and the kind each is filed under.
import { THEMES, PIECE, MAX_PIECES, themeOf } from "./themes.js";
import { needFromColumns } from "./columns.js";

/** The themes it copies: poi, land and routes (what a big box's query mostly wants). */
export const KINDS_IN = new Set(["poi", "land", "routes"].map((t) => THEMES.indexOf(t)));
/** Whether it holds a record: one of those themes'. (The rest, a road that's a park
 *  say, a query reads from the tiles.) */
export const inKinds = (r) => KINDS_IN.has(themeOf(r));
/** The theme bits of what it holds, poi's pieces' too: a query that reads it reads the
 *  tiles for the others. */
export const KINDS_BITS = [...KINDS_IN].reduce((b, i) => b | (1 << i), 0) | (((1 << MAX_PIECES) - 1) << PIECE);

// A record's kinds: each of these tags it has, as "key=value"; "~" if none. Filed under
// each (#442): every park is in leisure=park, the parking lot that's a park too, so a
// query for parks reads that kind alone (kindsFor), not each kind with a park or two in
// it somewhere. (Not type: mostly type=multipolygon, big, and no kind anyone asks for.)
export const KEYS = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse", "natural", "waterway", "boundary", "route", "aeroway", "piste:type", "golf", "power", "barrier"];
export function kindsOf(r) {
  const out = [];
  for (const k of KEYS) if (k in r.tags) out.push(`${k}=${r.tags[k]}`);
  return out.length ? out : ["~"];
}

// Whether a filter may match a record with these keys' entries (head columns', as
// js/goblin/columns.js needFromColumns): any other key, with some value or none.
const SOME = [[true, 7, 1], [null, 7, 1]];
function mayMatch(filter, given) {
  const keys = new Set([...filter.keys.filter((k) => typeof k === "string"), ...Object.keys(given)]);
  for (let i = 0; i < 64; i++) {
    const r = needFromColumns(filter, (k) => (Object.hasOwn(given, k) ? given[k] : SOME), [7, 1], [...keys]);
    if (!r) return true;
    if (!r.missing) return r.need !== 0;
    for (const k of r.missing) keys.add(k);
  }
  return true;
}
const kindsCache = new WeakMap(); // filter -> names -> answer
/** Of a copy's kinds (its names, "key=value" as kindsOf), the ones a query with this
 *  filter (js/core/filters.js makeFilter's: its keys) must read: a Set of their indices,
 *  or null where it can't say (it reads them all). Where whatever the filter matches has
 *  one of KEYS it reads (S), each such record is in the kinds of each of them it has, so
 *  of the last of them it has, k=v: so only those kinds are read, and of them only the
 *  ones it may match in, k's value v, the keys of S after k without one, any other key
 *  anything. A filter of several (anyOf: rules, or a layer's tags and `also`): the kinds
 *  of each, together. */
export function kindsFor(filter, names) {
  if (!Array.isArray(filter?.keys)) return null;
  let byNames = kindsCache.get(filter);
  if (!byNames) kindsCache.set(filter, (byNames = new WeakMap()));
  if (byNames.has(names)) return byNames.get(names);
  const S = KEYS.filter((k) => filter.keys.includes(k));
  let out = null;
  // (One of several that it matches: the kinds of each, together.)
  if (Array.isArray(filter.anyOf)) {
    out = new Set();
    for (const part of filter.anyOf) {
      const got = kindsFor(part, names);
      if (!got) { out = null; break; }
      for (const i of got) out.add(i);
    }
  } else if (S.length && !mayMatch(filter, Object.fromEntries(S.map((k) => [k, []])))) {
    out = new Set();
    names.forEach((name, i) => {
      const eq = name.indexOf("=");
      const k = name.slice(0, eq), at = S.indexOf(k);
      if (eq < 0 || at < 0) return;
      const given = { [k]: [[name.slice(eq + 1), 7, 1]] };
      for (const after of S.slice(at + 1)) given[after] = [];
      if (mayMatch(filter, given)) out.add(i);
    });
  }
  byNames.set(names, out);
  return out;
}

/** Of KEYS, the ones whose kinds a query with this filter may read, as kindsFor would
 *  say (a kind of another key, it says, isn't read): a Set, or null where it can't say
 *  (it reads them all). For a copy's root (#506): which of its pieces' kinds to read. */
export function kindKeysFor(filter) {
  if (!Array.isArray(filter?.keys)) return null;
  if (Array.isArray(filter.anyOf)) {
    const out = new Set();
    for (const part of filter.anyOf) {
      const got = kindKeysFor(part);
      if (!got) return null;
      for (const k of got) out.add(k);
    }
    return out;
  }
  const S = KEYS.filter((k) => filter.keys.includes(k));
  return S.length && !mayMatch(filter, Object.fromEntries(S.map((k) => [k, []]))) ? new Set(S) : null;
}

/** Whether a sorted run of kinds' names, first to last, may have one of these keys'. */
export const spansKeys = ([first, last], keys) => [...keys].some((k) => first < `${k}>` && last >= `${k}=`);
