// Lines OSM splits into pieces (a ski run, a street, a trail in several
// ways): pieces of a layer with the same name that share a point are one
// thing, so hovering one highlights them all, with the route relation that
// holds them, if it's on the layer too. Ski runs also need the same
// difficulty (two runs may share a name).

import { labelText } from "./labels.js";

const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : null);

/**
 * Sets _joined (a group key) and _pieces (how many OSM ways and relations)
 * on the features of lines joined with others; clears them on the rest.
 * Parts of one way (cut at the area's outline) are always together. A route
 * relation with the same name whose line a piece shares a point with is the whole
 * thing (a ski run's relation: "L'Aity"), joined with its pieces; relations
 * aren't joined with each other (a bus route's two directions stay apart).
 * @param {GeoJSON.FeatureCollection} fc
 */
export function joinPieces(fc) {
  const feats = (fc?.features || []).filter((f) => lineParts(f.geometry) && labelText(f.properties));
  for (const f of fc?.features || []) if (f.properties) { delete f.properties._joined; delete f.properties._pieces; }
  const parent = feats.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
  const pt = (p) => `${p[0]},${p[1]}`;
  const isRelation = (f) => f.properties["@type"] === "relation";
  // A relation's every point, by name: for the pieces on its line.
  const onRelation = new Map();
  feats.forEach((f, i) => {
    if (!isRelation(f)) return;
    for (const l of lineParts(f.geometry)) for (const p of l) onRelation.set(`${labelText(f.properties)}\u0000${pt(p)}`, i);
  });
  const seen = new Map(); // name, difficulty, and a point or the way -> first feature
  feats.forEach((f, i) => {
    const name = labelText(f.properties);
    const ends = [...new Set(lineParts(f.geometry).flat().map(pt))]; // every point: pieces may meet mid-way
    if (isRelation(f)) {
      const j = seen.get(`r\u0000${ref(f)}`); // parts of the relation cut at the outline
      if (j === undefined) seen.set(`r\u0000${ref(f)}`, i); else union(i, j);
      return;
    }
    const key = `${name}\u0000${f.properties["piste:difficulty"] || ""}`;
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
  const groups = new Map();
  feats.forEach((f, i) => {
    const g = find(i);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  });
  for (const [g, members] of groups) {
    const ways = new Set(members.map(ref));
    if (ways.size < 2) continue;
    for (const f of members) { f.properties._joined = `j${g}`; f.properties._pieces = ways.size; }
  }
  return fc;
}
