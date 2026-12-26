// Lines OSM splits into pieces (a ski run, a street, a trail in several
// ways): pieces of a layer with the same name that share a point are one
// thing, so hovering one highlights them all, with the route relation that
// holds them, if it's on the layer too. Where a plugin says what else must
// agree (_join: a run's difficulty, as two runs may share a name), so must that.
// Pieces in a route relation of their name (the goblin sidecar's "@route": its IDs,
// "a;b") are one too, though they don't touch: the Iron Horse Trail's unnamed bridge
// and crossings aren't on a layer of named trails.

import { labelText } from "./labeltext.js";
import { fromReader } from "./area.js";

// Numbers for [x, y] points, by open addressing over their coordinates' bits: a Map of Maps
// with float keys took 3 s for France's rivers' 3 million points.
export class PointNumbers {
  constructor(expected = 0) { this.grow(2 ** Math.max(16, Math.ceil(Math.log2(expected * 2 + 1)))); this.size = 0; }
  grow(cap) {
    const [xs, ys, ids] = [this.xs, this.ys, this.ids];
    this.cap = cap; this.xs = new Float64Array(cap); this.ys = new Float64Array(cap); this.ids = new Int32Array(cap).fill(-1);
    if (ids) for (let i = 0; i < ids.length; i++) if (ids[i] >= 0) this.place(xs[i], ys[i], ids[i]);
  }
  slot(x, y) {
    const bits = PointNumbers.bits;
    PointNumbers.f[0] = x; PointNumbers.f[1] = y;
    let h = Math.imul(bits[0] ^ Math.imul(bits[1], 0x9e3779b1), 0x85ebca6b) ^ Math.imul(bits[2] ^ Math.imul(bits[3], 0xc2b2ae35), 0x27d4eb2f);
    h ^= h >>> 15;
    const mask = this.cap - 1;
    for (let i = h & mask; ; i = (i + 1) & mask) if (this.ids[i] < 0 || (this.xs[i] === x && this.ys[i] === y)) return i;
  }
  place(x, y, id) { const i = this.slot(x, y); this.xs[i] = x; this.ys[i] = y; this.ids[i] = id; }
  of(p) {
    // (-0 is 0, as a Map key is.)
    const x = p[0] + 0, y = p[1] + 0;
    const i = this.slot(x, y);
    if (this.ids[i] >= 0) return this.ids[i];
    if (this.size * 2 >= this.cap) { this.grow(this.cap * 2); return this.of(p); }
    this.xs[i] = x; this.ys[i] = y; this.ids[i] = this.size;
    return this.size++;
  }
}
PointNumbers.f = new Float64Array(2);
PointNumbers.bits = new Int32Array(PointNumbers.f.buffer);

const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : null);

/**
 * Sets _joined (" j1 ", or " j1 j2 " for a stretch shared by two) and _pieces (how many OSM ways and relations)
 * on the features of lines joined with others; clears them on the rest.
 * Parts of one way (cut at the area's outline) are always together. A route
 * relation with the same name whose line a piece shares a point with is the whole
 * thing (a ski run's relation: "L'Aity"), joined with its pieces; relations
 * aren't joined with each other (a bus route's two directions stay apart).
 * @param {GeoJSON.FeatureCollection} fc
 */
// Same name, and the same _join where both have one (a run's relation has none).
const sameRun = (p, q) => labelText(p) === labelText(q) && (p._join == null || q._join == null || p._join === q._join);

export function joinPieces(fc) {
  const pre = presets.get(fc?.features);
  if (pre && fits(pre, fc.features)) return applyJoins(fc, pre);
  const feats = (fc?.features || []).filter((f) => lineParts(f.geometry) && labelText(f.properties));
  for (const f of fc?.features || []) if (f.properties) { delete f.properties._joined; delete f.properties._pieces; delete f.properties._partOf; }
  const parent = feats.map((_, i) => i);
  const find = (i) => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) { const next = parent[i]; parent[i] = r; i = next; }
    return r;
  };
  const union = (a, b) => { parent[find(a)] = find(b); };
  const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
  const isRelation = (f) => f.properties["@type"] === "relation";
  // Points, names and names with their _join, by number: keys of a name and a point are
  // name * 2^27 + point. (As "name, x,y" text, France's rivers, 50,000 ways, took 12 s.)
  const SHIFT = 2 ** 27;
  // Each named line's points, numbered once, when first asked (a layer of relations alone,
  // without bridges, never asks).
  let numbered = null, pointsOf = null;
  const number = () => {
    if (numbered) return;
    let total = 0;
    for (const f of feats) for (const l of lineParts(f.geometry)) total += l.length;
    numbered = new PointNumbers(total);
    pointsOf = feats.map((f) => lineParts(f.geometry).map((l) => Int32Array.from(l, pointNo)));
  };
  const pointNo = (p) => numbered.of(p);
  const numbers = new Map();
  const numberOf = (text) => {
    let n = numbers.get(text);
    if (n === undefined) numbers.set(text, (n = numbers.size));
    return n;
  };
  const nameNo = feats.map((f) => numberOf(`n\u0000${labelText(f.properties)}`));
  // (What follows by points only where it can join something: a layer of route relations
  // alone, France's 1,500 train routes, had every point keyed thrice for nothing.)
  const hasWays = feats.some((f) => !isRelation(f));
  // By point: a feature there and its key (name, or name and _join), in arrays; others
  // there, of other keys, in a Map by key * 2^27 + point (where rivers of two names meet).
  const byPoint = () => {
    const feat = new Int32Array(numbered.size).fill(-1), keyOf = new Int32Array(numbered.size), more = new Map();
    return {
      get: (p, key) => (feat[p] >= 0 && keyOf[p] === key ? feat[p] : more.get(key * SHIFT + p)),
      set: (p, key, i) => {
        if (feat[p] < 0 || keyOf[p] === key) { feat[p] = i; keyOf[p] = key; } else more.set(key * SHIFT + p, i);
      },
    };
  };
  if (hasWays) number();
  // A relation's every point, by name: for the pieces on its line.
  const onRelation = hasWays ? byPoint() : null;
  feats.forEach((f, i) => {
    if (!hasWays || !isRelation(f)) return;
    for (const l of pointsOf[i]) for (const p of l) onRelation.set(p, nameNo[i], i);
  });
  const seen = new Map(); // a way's or relation's ref (by name and _join) -> first feature
  const seenAt = hasWays ? byPoint() : null; // name and _join, and a point -> first feature
  const lastSeen = hasWays ? new Int32Array(numbered.size).fill(-1) : null; // a point -> the last feature through it
  feats.forEach((f, i) => {
    if (isRelation(f)) {
      const j = seen.get(`r\u0000${ref(f)}`); // parts of the relation cut at the outline
      if (j === undefined) seen.set(`r\u0000${ref(f)}`, i); else union(i, j);
      return;
    }
    const key = numberOf(`j\u0000${labelText(f.properties)}\u0000${f.properties._join ?? ""}`);
    const k = `${key}\u0000${ref(f)}`;
    const j = seen.get(k);
    if (j === undefined) seen.set(k, i); else union(i, j);
    // Every point (each once): pieces may meet mid-way.
    const ends = [];
    for (const l of pointsOf[i]) for (const p of l) if (lastSeen[p] !== i) { lastSeen[p] = i; ends.push(p); }
    for (const e of ends) {
      const j = seenAt.get(e, key);
      if (j === undefined) seenAt.set(e, key, i);
      else union(i, j);
    }
    for (const e of ends) {
      const r = onRelation.get(e, nameNo[i]);
      if (r !== undefined) union(i, r);
    }
  });
  // Pieces of one route (and the route, if it's on the layer).
  const byRoute = new Map(); // route id, name, _join -> first feature
  feats.forEach((f, i) => {
    const ids = isRelation(f) ? [String(f.properties["@id"])] : String(f.properties["@route"] ?? "").split(";").filter(Boolean);
    for (const id of ids) {
      const k = `${id}\u0000${labelText(f.properties)}\u0000${f.properties._join ?? ""}`;
      const j = byRoute.get(k);
      if (j === undefined) byRoute.set(k, i);
      else union(i, j);
    }
  });
  // A stretch two runs share is often a way of its own, unnamed: one whose
  // ends both touch pieces of a run joins them and is part of it (of each
  // run, if it's shared).
  const bridges = new Map(); // way -> { parts (a way cut at the outline), ends }
  for (const f of fc?.features || []) {
    const parts = lineParts(f.geometry);
    if (!parts || labelText(f.properties) || f.properties?.type === "route") continue;
    number();
    const b = bridges.get(ref(f)) || { parts: [], ends: [] };
    b.parts.push(f);
    for (const l of parts) b.ends.push(pointNo(l[0]), pointNo(l.at(-1)));
    bridges.set(ref(f), b);
  }
  // Named lines through each point a bridge ends at (only those: the rest aren't asked).
  const at = new Map();
  for (const b of bridges.values()) for (const e of [b.ends[0], b.ends.at(-1)]) at.set(e, []);
  if (at.size) feats.forEach((f, i) => {
    for (const l of pointsOf[i]) for (const p of l) at.get(p)?.push(i);
  });
  const bridging = []; // [a named line it's part of, its parts]
  for (const b of bridges.values()) {
    // The way's own ends: the first and last over its parts (the others are
    // where it was cut at the outline).
    const [a, z] = [b.ends[0], b.ends.at(-1)].map((e) => at.get(e) || []);
    for (const i of a) {
      const j = z.find((j) => sameRun(feats[i].properties, feats[j].properties));
      if (j === undefined) continue;
      union(i, j);
      bridging.push([i, b.parts]);
    }
  }
  const groups = new Map();
  feats.forEach((f, i) => {
    const g = find(i);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  });
  for (const [i, parts] of bridging) {
    const members = groups.get(find(i));
    for (const f of parts) if (!members.includes(f)) members.push(f);
  }
  const keys = new Map(); // feature -> its groups' keys
  for (const [g, members] of groups) {
    const ways = new Set(members.map(ref));
    if (ways.size < 2) continue;
    for (const f of members) {
      keys.set(f, [...(keys.get(f) || []), `j${g}`]);
      f.properties._pieces = Math.max(f.properties._pieces || 0, ways.size);
    }
  }
  // " j1 j2 ": a shared stretch is in each of its runs.
  for (const [f, ks] of keys) f.properties._joined = ` ${ks.join(" ")} `;
  // An unnamed stretch: the names of the runs it's part of.
  for (const [g, members] of groups) {
    const name = members.map((f) => labelText(f.properties)).find(Boolean);
    for (const f of members) if (!labelText(f.properties) && keys.has(f)) f.properties._partOf = [...new Set([...(f.properties._partOf ? f.properties._partOf.split("; ") : []), name])].join("; ");
  }
  return fc;
}

// Joins worked out where the layer was read (js/goblin/worker.js, #1145), by the features
// they're for: used while those are what joinPieces would join them by (keyOf), the same
// shapes (js/shared/area.js fromReader) in the same order; else joinPieces works them out.
const presets = new WeakMap();
// What joinPieces reads of a feature, but its shape.
const keyOf = (f) => {
  const p = f.properties || {};
  return `${p["@type"]}/${p["@id"]}|${p._outside ? 1 : 0}|${labelText(p)}|${p._join ?? ""}|${p.type === "route" ? 1 : 0}|${p["@route"] ?? ""}`;
};
const fits = (pre, features) => pre.keys.length === features.length && features.every((f, i) => keyOf(f) === pre.keys[i] && (!lineParts(f.geometry) || fromReader(f.geometry)));
function applyJoins(fc, { joined, pieces, partOf }) {
  fc.features.forEach((f, i) => {
    const p = f.properties;
    if (!p) return;
    delete p._joined; delete p._pieces; delete p._partOf;
    if (joined[i] != null) p._joined = joined[i];
    if (pieces[i] != null) p._pieces = pieces[i];
    if (partOf[i] != null) p._partOf = partOf[i];
  });
  return fc;
}

/** In the worker: a layer's joins (joinPieces, on these features, which it changes), to send. */
export function joinsOf(features) {
  joinPieces({ features });
  return {
    keys: features.map(keyOf),
    joined: features.map((f) => f.properties?._joined ?? null),
    pieces: features.map((f) => f.properties?._pieces ?? null),
    partOf: features.map((f) => f.properties?._partOf ?? null),
  };
}

/** On the page: the worker's joins (joinsOf) for these features, for joinPieces. */
export function presetJoins(fc, joins) {
  if (joins && fc?.features) presets.set(fc.features, joins);
  return fc;
}

