// Lines OSM splits into pieces (a ski run, a street, a trail in several
// ways): pieces of a layer with the same name that share a point are one
// thing, so hovering one highlights them all, with the route relation that
// holds them, if it's on the layer too. Where a plugin says what else must
// agree (_join: a run's difficulty, as two runs may share a name), so must that.
// Pieces in a route relation of their name (the goblin sidecar's "@route": its IDs,
// "a;b") are one too, though they don't touch: the Iron Horse Trail's unnamed bridge
// and crossings aren't on a layer of named trails.

import { labelText } from "./labels.js";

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
  const feats = (fc?.features || []).filter((f) => lineParts(f.geometry) && labelText(f.properties));
  for (const f of fc?.features || []) if (f.properties) { delete f.properties._joined; delete f.properties._pieces; delete f.properties._partOf; }
  const parent = feats.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
  const pt = (p) => `${p[0]},${p[1]}`;
  const isRelation = (f) => f.properties["@type"] === "relation";
  // (What follows by points only where it can join something: a layer of route relations
  // alone, France's 1,500 train routes, had every point keyed thrice for nothing.)
  const hasWays = feats.some((f) => !isRelation(f));
  // A relation's every point, by name: for the pieces on its line.
  const onRelation = new Map();
  feats.forEach((f, i) => {
    if (!hasWays || !isRelation(f)) return;
    for (const l of lineParts(f.geometry)) for (const p of l) onRelation.set(`${labelText(f.properties)}\u0000${pt(p)}`, i);
  });
  const seen = new Map(); // name, _join, and a point or the way -> first feature
  feats.forEach((f, i) => {
    const name = labelText(f.properties);
    if (isRelation(f)) {
      const j = seen.get(`r\u0000${ref(f)}`); // parts of the relation cut at the outline
      if (j === undefined) seen.set(`r\u0000${ref(f)}`, i); else union(i, j);
      return;
    }
    const ends = [...new Set(lineParts(f.geometry).flat().map(pt))]; // every point: pieces may meet mid-way
    const key = `${name}\u0000${f.properties._join ?? ""}`;
    for (const k of [ref(f), ...ends]) {
      const j = seen.get(`${key}\u0000${k}`);
      if (j === undefined) seen.set(`${key}\u0000${k}`, i);
      else union(i, j);
    }
    for (const e of ends) {
      const r = onRelation.get(`${name}\u0000${e}`);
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
    const b = bridges.get(ref(f)) || { parts: [], ends: [] };
    b.parts.push(f);
    for (const l of parts) b.ends.push(pt(l[0]), pt(l.at(-1)));
    bridges.set(ref(f), b);
  }
  const at = new Map(); // point -> named lines through it (none to look up: no bridges)
  if (bridges.size) feats.forEach((f, i) => {
    for (const l of lineParts(f.geometry)) for (const p of l) {
      if (!at.has(pt(p))) at.set(pt(p), []);
      at.get(pt(p)).push(i);
    }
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
