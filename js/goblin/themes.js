// SPDX-License-Identifier: AGPL-3.0-only
// Themes for the goblin sidecar's tiles ("goblin-2"): each tile's records split into a
// few groups, so a query downloads the ones that can hold what it asks for. Each tile
// starts with a head: its distinct tag sets, cut down (probes), each with the themes
// and types it's in. A query's filter runs on the probes to pick the themes.
//
// A probe keeps a tag's value when it's a vocabulary word or common in the tile, and
// the key is one a query can test (tools/goblin/keys.mjs) but not a name, address,
// note or the like; otherwise only the key ("stripped"). A filter that reads a stripped key's
// value, or lists the keys, can't be answered from the probe: the probe's themes are
// read ("maybe"). So a theme left out never holds a match.

import { NAME_KEYS, norm } from "../core/filters.js";

export const THEMES = ["poi", "buildings", "addresses", "points", "land", "roads", "routes"];

const POINTY = new Set(["tree", "shrub", "crossing", "street_lamp", "traffic_signals", "stop", "give_way", "bus_stop", "pole", "tower", "gate", "bollard", "kerb", "turning_circle", "milestone", "rock"]);
export const PLACE_KEYS = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse"];
const LAND = ["landuse", "natural", "waterway", "water", "landcover", "barrier", "power", "man_made"];

/** A record's theme (an index into THEMES). Any choice is correct; a good one saves bytes. */
export function themeOf(r) {
  const t = r.tags;
  if (r.t === "r" && (t.type === "route" || t.type === "route_master" || t.type === "boundary" || t.type === "network" || t.boundary)) return 6;
  // A building that's also a place (a shop, a school, a church): with the places, so a
  // search for those doesn't read every plain building.
  if (t.building || t["building:part"]) return PLACE_KEYS.some((k) => k in t) ? 0 : 1;
  if (r.t === "n" && !t.name && Object.values(t).some((v) => POINTY.has(v))) return 3;
  if (t.highway || t.railway || t.aeroway || t.public_transport) return 5;
  if (LAND.some((k) => k in t)) return 4;
  if (Object.keys(t).every((k) => k.startsWith("addr:") || k === "source")) return 2;
  return 0;
}

// Keys whose values a probe never keeps: names, addresses, references, notes.
export const DESCRIPTIVE = /^(addr:|name|alt_name|old_name|official_name|short_name|loc_name|source|check_date|opening_hours|note|description|website|phone|email|wikidata|wikipedia|ref|operator|brand|survey|fixme|start_date|height|level|gtfs|network:wikidata|operator:wikidata|brand:wikidata|building:levels)/;
export const MIN_USES = 10;
// A value from a tag's vocabulary (leisure=swimming_pool, surface=compacted, a ;-list
// of them): kept however rare, as layers ask for them. Free text and numbers are kept
// only when common.
export const WORD = /^[a-z][a-z_]{0,39}(;[a-z][a-z_]{0,39})*$/;

// ---------- names ----------
// A head can't keep names, so a name search would read every theme. Instead it has,
// per theme, a Bloom filter of the words in its names (NAME_KEYS and brand, as
// js/core/filters.js's name and names filters read them): a theme where some word of
// the name is missing can't hold it. (A Bloom filter can say yes wrongly, never no.)
const BITS_PER_WORD = 12, HASHES = 6;
// In it: each word, each pair of words side by side, and each whole name ("=…").
const words = (v) => norm(v).trim().split(" ").filter(Boolean);
const pairs = (ws) => ws.slice(1).map((w, i) => `${ws[i]} ${w}`);
const entries = (v) => { const ws = words(v); return [...ws, ...pairs(ws), `=${ws.join(" ")}`]; };
// Which hash (index.json's nameHash): 1, before (its b signed, as `(b >>> 0) | 1` gives
// it, so for about 4 in 10 words some bits (a + i * b) % m came out negative and went
// unused, #331); 2, b unsigned, every bit used (#329).
export const NAME_HASH = 2;
function hashes(word, nameHash) {
  let a = 2166136261, b = 5381;
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return [a >>> 0, nameHash >= 2 ? (b | 1) >>> 0 : (b >>> 0) | 1];
}
const bitsOf = (word, m, nameHash = NAME_HASH) => { const [a, b] = hashes(word, nameHash); return Array.from({ length: HASHES }, (_, i) => (a + i * b) % m); };
function bloom(set, nameHash) {
  const m = Math.max(64, Math.ceil((set.size * BITS_PER_WORD) / 8) * 8);
  const bytes = new Uint8Array(m / 8);
  for (const w of set) for (const bit of bitsOf(w, m, nameHash)) bytes[bit >> 3] |= 1 << (bit & 7);
  return bytes;
}
// (Hash 1's negative bits: bloom set none of those, so they say nothing here either;
// read as unset, they had the word missing wherever it was, #331.)
const has = (bytes, word, nameHash) => bitsOf(word, bytes.length * 8, nameHash).every((bit) => bit < 0 || (bytes[bit >> 3] >> (bit & 7)) & 1);
function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The theme bits whose names could hold one of `names`: as a whole name (exact), or
 *  as words in a row in a name (every word and pair of words there). A head with no
 *  names' filters (#406): any theme may. */
export function themesNamed(head, names, exact = false, nameHash = 1) {
  if (!head.names) return ~0;
  head.blooms ||= head.names.map((s) => (s ? fromBase64(s) : null));
  const tests = names.map((n) => { const ws = words(n); return exact ? [`=${ws.join(" ")}`] : [...ws, ...pairs(ws)]; });
  let need = 0;
  head.blooms.forEach((b, i) => {
    if (b && tests.some((es) => es.every((e) => has(b, e, nameHash)))) need |= 1 << i;
  });
  return need;
}

// ---------- way names ----------
// The names filter (js/core/filters.js, for js/core/gaps.js) looks for ways by their
// whole name, often hundreds of names at once: so many that the Bloom filters say yes
// in nearly every theme. A tile also holds, apart from its head and read only for
// that filter, each theme's way names as sorted 32-bit hashes: [count per theme,
// then the hashes, theme by theme], little-endian. (A name wrongly found there
// costs a theme's read, never a way.)
export function nameHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A tile's way names (records theme by theme, THEMES' order), as bytes to store. */
export function wayNamesOf(parts) {
  const lists = parts.map((rs) => [...new Set(rs.filter((r) => r.t === "w" && typeof r.tags?.name === "string").map((r) => nameHash(r.tags.name)))].sort((a, b) => a - b));
  const view = new DataView(new ArrayBuffer(4 * (lists.length + lists.reduce((n, l) => n + l.length, 0))));
  let at = 0;
  for (const l of lists) { view.setUint32(at, l.length, true); at += 4; }
  for (const l of lists) for (const h of l) { view.setUint32(at, h, true); at += 4; }
  return new Uint8Array(view.buffer);
}

/** wayNamesOf's bytes, back: per theme, a Set of hashes. */
export function readWayNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const counts = THEMES.map((_, i) => view.getUint32(4 * i, true));
  let at = 4 * THEMES.length;
  return counts.map((n) => { const set = new Set(); for (let k = 0; k < n; k++, at += 4) set.add(view.getUint32(at, true)); return set; });
}

/** The theme bits that hold a way named one of `names`. */
export function themesWithWays(lists, names) {
  const hs = names.map(nameHash);
  let need = 0;
  lists.forEach((set, i) => { if (hs.some((h) => set.has(h))) need |= 1 << i; });
  return need;
}

/** What a query's filter (makeFilter's [name, ...args]) needs beyond its test: every
 *  theme (a filter by ID), or the names it looks for (themesNamed), whole or not, and
 *  whether those are only ways' (themesWithWays). */
export function hintsOf([name, ...args]) {
  if (["relation", "relations", "way"].includes(name)) return { everything: true };
  if (name === "name") return { names: [args[0]] };
  if (name === "names") return { names: args[0], exact: true, ways: true };
  return {};
}

/** A tile's head: { probes: [[tags kept, keys stripped, type bits (n 1, w 2, r 4), theme bits], …] }.
 *  With `blooms` (only to test reading older heads, #406), also names: per theme, its
 *  names' Bloom filter (base64), or null. */
const TYPE_BIT = { n: 1, w: 2, r: 4 };
// bits: each record's theme bits, if not its theme's alone (goblin-10: a poi record's
// piece too, poiPieces). nameHash: the names' (NAME_HASH; 1 as before, for tests).
export function headOf(records, { keys = null, bits = null, blooms = false, nameHash = NAME_HASH } = {}) {
  const themes = records.map(themeOf);
  const uses = new Map();
  for (const r of records) for (const k in r.tags) { const kv = `${k}=${r.tags[k]}`; uses.set(kv, (uses.get(kv) || 0) + 1); }
  // (Whether a key can be kept at all, by its name: asked once per key.)
  const keyable = new Map();
  const canKeep = (k) => { let c = keyable.get(k); if (c === undefined) keyable.set(k, (c = !DESCRIPTIVE.test(k) && (!keys || keys.has(k)))); return c; };
  const probes = new Map();
  records.forEach((r, i) => {
    const kept = {}, stripped = [];
    for (const k of Object.keys(r.tags).sort()) {
      const v = r.tags[k];
      if (canKeep(k) && (WORD.test(v) || uses.get(`${k}=${v}`) >= MIN_USES)) kept[k] = v;
      else stripped.push(k);
    }
    // One probe per distinct kept tags in a theme: the keys stripped are all its
    // records' (a key stripped from any of them reads as "maybe" for all).
    const key = themes[i] + JSON.stringify(kept);
    let p = probes.get(key);
    if (!p) probes.set(key, (p = [kept, new Set(), 0, 0]));
    for (const k of stripped) p[1].add(k);
    p[2] |= TYPE_BIT[r.t];
    p[3] |= bits ? bits[i] : 1 << themes[i];
  });
  const head = { probes: [...probes.values()].map(([kept, stripped, types, themes]) => [kept, [...stripped].sort(), types, themes]) };
  if (!blooms) return head;
  const named = THEMES.map(() => new Set());
  for (const [i, r] of records.entries()) {
    const set = named[themes[i]];
    for (const k of [...NAME_KEYS, "brand"]) if (typeof r.tags[k] === "string") for (const e of entries(r.tags[k])) set.add(e);
  }
  return { ...head, names: named.map((set) => (set.size ? toBase64(bloom(set, nameHash)) : null)) };
}

// ---------- poi pieces (goblin-10) ----------
// A tile's poi, sorted by what each is (its first PLACE_KEYS tag), in pieces read
// apart, so a query for schools reads the piece with the schools, not the whole poi
// (#333). Each piece has a theme bit of its own after THEMES' (PIECE + its index);
// a poi record's theme bits are poi's and its piece's. At most MAX_PIECES pieces,
// each, but the last, of at least PIECE_WEIGHT (about its JSON's bytes).
export const PIECE = THEMES.length;
export const MAX_PIECES = 24;
export const PIECE_WEIGHT = 8192;
const kindOf = (r) => { for (const k of PLACE_KEYS) if (k in r.tags) return `${k}=${r.tags[k]}`; return "~"; };
const pointsOf = (g) => {
  if (!g) return 0;
  switch (g.type) {
    case "Point": return 1;
    case "LineString": case "MultiPoint": return g.coordinates.length;
    case "Polygon": case "MultiLineString": return g.coordinates.reduce((n, l) => n + l.length, 0);
    case "MultiPolygon": return g.coordinates.reduce((n, p) => n + p.reduce((m, l) => m + l.length, 0), 0);
    case "GeometryCollection": return g.geometries.reduce((n, x) => n + pointsOf(x), 0);
  }
  return 0;
};
const weightOf = (r) => {
  let n = 16 + 8 * (pointsOf(r.g) + pointsOf(r.o));
  for (const k in r.tags) n += k.length + (typeof r.tags[k] === "string" ? r.tags[k].length : 8);
  return n;
};
/** A tile's poi records, in pieces: [records, …], sorted by kind (UTF-16 order, as
 *  JS sorts), each kind's in their order. */
export function poiPieces(records) {
  const kinds = new Map();
  for (const r of records) { const k = kindOf(r); if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(r); }
  const sorted = [...kinds.keys()].sort();
  const total = records.reduce((n, r) => n + weightOf(r), 0);
  const min = Math.max(PIECE_WEIGHT, Math.ceil(total / (MAX_PIECES - 1))); // (so at most MAX_PIECES)
  const pieces = [];
  let cur = [], w = 0;
  for (const k of sorted) {
    for (const r of kinds.get(k)) { cur.push(r); w += weightOf(r); }
    if (w >= min) { pieces.push(cur); cur = []; w = 0; }
  }
  if (cur.length) pieces.push(cur);
  return pieces;
}
/** The theme bits of a tile's pieces (index.json's t.pieces: their sizes). */
export const pieceBits = (pieces) => (pieces || []).reduce((m, _, j) => m | (1 << (PIECE + j)), 0);

const TYPE_BITS = [[1, "node"], [2, "way"], [4, "relation"]];

/** The theme bits a filter needs from a head: every theme of a probe that matches, or might. */
export function themesFor(head, filter) {
  let need = 0;
  for (const [kept, stripped, types, themes] of head.probes) {
    if ((need & themes) === themes) continue;
    const gone = new Set(stripped);
    let unsure = false;
    const tags = new Proxy(kept, {
      get: (t, k) => { if (gone.has(k)) unsure = true; return t[k]; },
      // (A stripped key is in some of the probe's records, maybe not all: "maybe".)
      has: (t, k) => { if (gone.has(k)) unsure = true; return k in t || gone.has(k); },
      ownKeys: (t) => { unsure = true; return Reflect.ownKeys(t); },
      getOwnPropertyDescriptor: (t, k) => { unsure = true; return Reflect.getOwnPropertyDescriptor(t, k); },
    });
    for (const [bit, type] of TYPE_BITS) {
      if (!(types & bit)) continue;
      unsure = false;
      let hit;
      try { hit = filter(tags, type, undefined); } catch { hit = true; }
      if (hit || unsure) { need |= themes; break; }
    }
  }
  return need;
}
