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

import { NOISE } from "../shared/filters.js";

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
  if (r.t === "n" && !t.name && Object.entries(t).some(([k, v]) => POINTY.has(v) && !NOISE.test(k))) return 3;
  if (t.highway || t.railway || t.aeroway || t.public_transport) return 5;
  if (LAND.some((k) => k in t)) return 4;
  // (Only noise, #1531: what an import left, a source alone, say. A node with the points, a way or
  // relation with the land: not the addresses, nor the places most layers read.)
  const keys = Object.keys(t).filter((k) => k !== "@town" && k !== "@region");
  if (keys.length && keys.every((k) => NOISE.test(k))) return r.t === "n" ? 3 : 4;
  if (Object.keys(t).every((k) => k.startsWith("addr:") || NOISE.test(k))) return 2;
  return 0;
}

// Keys whose values a probe never keeps: names, addresses, references, notes.
export const DESCRIPTIVE = /^(addr:|name|alt_name|old_name|official_name|short_name|loc_name|source|check_date|opening_hours|note|description|website|phone|email|wikidata|wikipedia|ref|operator|brand|survey|fixme|start_date|height|level|gtfs|network:wikidata|operator:wikidata|brand:wikidata|building:levels)/;
export const MIN_USES = 10;
// A value from a tag's vocabulary (leisure=swimming_pool, surface=compacted, a ;-list
// of them): kept however rare, as layers ask for them. Free text and numbers are kept
// only when common.
export const WORD = /^[a-z][a-z_]{0,39}(;[a-z][a-z_]{0,39})*$/;

/** What a query's filter (makeFilter's [name, ...args]) needs beyond its test: every
 *  theme (a filter by ID), or the names it looks for. */
export function hintsOf([name, ...args]) {
  if (["relation", "relations", "way"].includes(name)) return { everything: true };
  if (name === "name") return { names: [args[0]] };
  return {};
}

/** A tile's head: { probes: [[tags kept, keys stripped, type bits (n 1, w 2, r 4), theme bits, records], …] }:
 *  records, how many of the tile's records the probe is (#523; older heads haven't it).
 *  (Older heads also had names: per theme, a Bloom filter of its names, unread since #406.) */
const TYPE_BIT = { n: 1, w: 2, r: 4 };
// bits: each record's theme bits, if not its theme's alone (goblin-10: a poi record's
// area's too, below).
export function headOf(records, { keys = null, bits = null } = {}) {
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
    if (!p) probes.set(key, (p = [kept, new Set(), 0, 0, 0]));
    for (const k of stripped) p[1].add(k);
    p[2] |= TYPE_BIT[r.t];
    p[3] |= bits ? bits[i] : 1 << themes[i];
    p[4]++;
  });
  return { probes: [...probes.values()].map(([kept, stripped, ...rest]) => [kept, [...stripped].sort(), ...rest]) };
}

// ---------- poi's pieces ----------
// A tile's poi is read in pieces. Since goblin-17 (#1390) each is a block of what's near by, in
// one of at most MAX_AREAS areas of the tile (t.pieceAreas), and a poi record's theme bits are
// poi's and its area's (PIECE + its number): so a query for a rare tag reads the areas the head
// says have it. Before, a piece was of a few kinds of thing, and had a bit of its own.
export const PIECE = THEMES.length;
export const MAX_AREAS = 24;
/** The theme bit of a tile's piece j. */
export const pieceBit = (t, j) => 1 << (PIECE + (t.pieceAreas ? t.pieceAreas[j] : j));
/** The theme bits of a tile's pieces (index.json's t.pieces: their sizes). */
export const pieceBits = (t) => (t.pieces || []).reduce((m, _, j) => m | pieceBit(t, j), 0);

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
