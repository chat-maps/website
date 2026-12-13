// SPDX-License-Identifier: AGPL-3.0-only
// Themes for the goblin sidecar's tiles ("goblin-2"): each tile's records split into a
// few groups, so a query downloads the ones that can hold what it asks for. Each tile
// starts with a head: its distinct tag sets, cut down (probes), each with the themes
// and types it's in. A query's filter runs on the probes to pick the themes.
//
// A probe keeps a tag's value when it's a vocabulary word or common in the tile, and
// the key isn't a name, address, note or the like; otherwise only the key ("stripped"). A filter that reads a stripped key's
// value, or lists the keys, can't be answered from the probe: the probe's themes are
// read ("maybe"). So a theme left out never holds a match.

export const THEMES = ["poi", "buildings", "addresses", "points", "land", "roads", "routes"];

const POINTY = new Set(["tree", "shrub", "crossing", "street_lamp", "traffic_signals", "stop", "give_way", "bus_stop", "pole", "tower", "gate", "bollard", "kerb", "turning_circle", "milestone", "rock"]);
const LAND = ["landuse", "natural", "waterway", "water", "landcover", "barrier", "power", "man_made"];

/** A record's theme (an index into THEMES). Any choice is correct; a good one saves bytes. */
export function themeOf(r) {
  const t = r.tags;
  if (r.t === "r" && (t.type === "route" || t.type === "route_master" || t.type === "boundary" || t.type === "network" || t.boundary)) return 6;
  if (t.building || t["building:part"]) return 1;
  if (r.t === "n" && !t.name && Object.values(t).some((v) => POINTY.has(v))) return 3;
  if (t.highway || t.railway || t.aeroway || t.public_transport) return 5;
  if (LAND.some((k) => k in t)) return 4;
  if (Object.keys(t).every((k) => k.startsWith("addr:") || k === "source")) return 2;
  return 0;
}

// Keys whose values a probe never keeps: names, addresses, references, notes.
const DESCRIPTIVE = /^(addr:|name|alt_name|old_name|official_name|short_name|loc_name|source|check_date|opening_hours|note|description|website|phone|email|wikidata|wikipedia|ref|operator|brand|survey|fixme|start_date|height|level|gtfs|network:wikidata|operator:wikidata|brand:wikidata|building:levels)/;
export const MIN_USES = 10;
// A value from a tag's vocabulary (leisure=swimming_pool, surface=compacted, a ;-list
// of them): kept however rare, as layers ask for them. Free text and numbers are kept
// only when common.
const WORD = /^[a-z][a-z_]{0,39}(;[a-z][a-z_]{0,39})*$/;

/** A tile's head: [[tags kept, keys stripped, type bits (n 1, w 2, r 4), theme bits], …]. */
export function headOf(records) {
  const uses = new Map();
  for (const r of records) for (const [k, v] of Object.entries(r.tags)) uses.set(`${k}=${v}`, (uses.get(`${k}=${v}`) || 0) + 1);
  const probes = new Map();
  for (const r of records) {
    const kept = {}, stripped = [];
    for (const k of Object.keys(r.tags).sort()) {
      const v = r.tags[k];
      if (!DESCRIPTIVE.test(k) && (WORD.test(v) || uses.get(`${k}=${v}`) >= MIN_USES)) kept[k] = v;
      else stripped.push(k);
    }
    const key = JSON.stringify([kept, stripped]);
    const p = probes.get(key) || [kept, stripped, 0, 0];
    p[2] |= { n: 1, w: 2, r: 4 }[r.t];
    p[3] |= 1 << themeOf(r);
    probes.set(key, p);
  }
  return [...probes.values()];
}

const TYPE_BITS = [[1, "node"], [2, "way"], [4, "relation"]];

/** The theme bits a filter needs from a head: every theme of a probe that matches, or might. */
export function themesFor(head, filter) {
  let need = 0;
  for (const [kept, stripped, types, themes] of head) {
    if ((need & themes) === themes) continue;
    const gone = new Set(stripped);
    let unsure = false;
    const tags = new Proxy(kept, {
      get: (t, k) => { if (gone.has(k)) unsure = true; return t[k]; },
      has: (t, k) => k in t || gone.has(k),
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
