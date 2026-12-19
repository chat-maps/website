// SPDX-License-Identifier: AGPL-3.0-only
// Spatial operations on features (a prototype, #423): what turns them into answers.
// Each takes a FeatureCollection or an array of features, and gives a FeatureCollection
// (features copied, with what was worked out in their properties: _metres, _count …).
// Distances are as the crow flies, to the nearest part of a shape (0 inside it).

import { distanceTo } from "../core/distance.js";
import { featureInArea, inArea } from "../core/area.js";
import { geometryLength, geometryArea } from "../core/measure.js";

const list = (x) => (Array.isArray(x) ? x : x?.features || []);
const fc = (features) => ({ type: "FeatureCollection", features });
const copy = (f, props) => ({ ...f, properties: { ...f.properties, ...props } });

/** A feature's point: its own, or the middle of its shape's box. */
export function pointOf(f) {
  const g = f.geometry;
  if (!g) return null;
  if (g.type === "Point") return g.coordinates;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates ?? g.geometries.map((x) => x.coordinates));
  return [(w + e) / 2, (s + n) / 2];
}
const boxOf = (f) => {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  if (f.geometry) walk(f.geometry.type === "GeometryCollection" ? f.geometry.geometries.map((x) => x.coordinates) : f.geometry.coordinates);
  return [w, s, e, n];
};
// An area as inArea takes it: a feature, a geometry, an osm.area(), or a list of them.
const outline = (a) => [].concat(a).map((x) => x.geometry || x);

/** Those inside the area (a place from osm.area, a feature or a geometry). */
export const within = (fs, area) => fc(list(fs).filter((f) => featureInArea(f, outline(area))));

/** Metres between two features (or points [lng, lat]): from the first's point to the second's nearest part. */
export const distance = (a, b) => distanceTo(Array.isArray(a) ? a : pointOf(a), Array.isArray(b) ? { type: "Point", coordinates: b } : b.geometry);

// Features by grid cell (~1 km), so a "what's near" looks at a few cells, not every feature.
function grid(fs, cell = 0.01) {
  const cells = new Map();
  for (const f of fs) {
    const [w, s, e, n] = boxOf(f);
    if (!Number.isFinite(w)) continue;
    for (let x = Math.floor(w / cell); x <= Math.floor(e / cell); x++) for (let y = Math.floor(s / cell); y <= Math.floor(n / cell); y++) {
      const k = `${x},${y}`;
      (cells.get(k) || cells.set(k, []).get(k)).push(f);
    }
  }
  // Those whose box is in a cell round p, within `m` metres.
  return (p, m) => {
    const dy = m / 111000 + cell, dx = m / (111000 * Math.cos((p[1] * Math.PI) / 180)) + cell, out = new Set();
    for (let x = Math.floor((p[0] - dx) / cell); x <= Math.floor((p[0] + dx) / cell); x++) for (let y = Math.floor((p[1] - dy) / cell); y <= Math.floor((p[1] + dy) / cell); y++) for (const f of cells.get(`${x},${y}`) || []) out.add(f);
    return out;
  };
}

/**
 * Those of `fs` within `metres` of any of `others`, each with _metres (to the nearest) and
 * _nearest (its name); `invert`: those farther than that ("homes more than 1 km from a grocery").
 */
export function near(fs, others, metres, { invert = false } = {}) {
  const around = grid(list(others));
  const out = [];
  for (const f of list(fs)) {
    const p = pointOf(f);
    if (!p) continue;
    let best = Infinity, who = null;
    for (const o of around(p, metres)) { const d = distanceTo(p, o.geometry); if (d < best) (best = d), (who = o); }
    if ((best <= metres) !== invert) out.push(copy(f, best < Infinity ? { _metres: Math.round(best), _nearest: who?.properties?.name ?? null } : {}));
  }
  return fc(out);
}

/** The `k` nearest `point` ([lng, lat]), nearest first, each with _metres. */
export const nearest = (point, fs, k = 1) => fc(list(fs).map((f) => [distanceTo(point, f.geometry), f]).sort((a, b) => a[0] - b[0]).slice(0, k).map(([d, f]) => copy(f, { _metres: Math.round(d) })));

/** How many, how long (m, of lines), how big (m², of areas). */
export function measure(fs) {
  const all = list(fs);
  return { count: all.length, metres: Math.round(all.reduce((m, f) => m + geometryLength(f.geometry), 0)), squareMetres: Math.round(all.reduce((m, f) => m + geometryArea(f.geometry), 0)) };
}

/** How many of `fs` are in each of `areas` (by their point), as the areas with _count (and _perKm2). */
export function countBy(fs, areas) {
  const pts = list(fs).map(pointOf).filter(Boolean);
  return fc(list(areas).map((a) => {
    const g = a.geometry || a, n = pts.filter((p) => inArea(p, [g])).length, km2 = geometryArea(g) / 1e6;
    return { type: "Feature", properties: { name: a.name ?? a.properties?.name ?? null, osm: a.osm ?? null, _count: n, ...(km2 ? { _perKm2: +(n / km2).toFixed(2) } : {}) }, geometry: g };
  }));
}

/** Those whose shape is only a point ("golf courses that are just a dot", #420). The
 *  sidecar keeps some shapes only as points (those the basemap draws): not all are. */
export const points = (fs) => fc(list(fs).filter((f) => f.geometry?.type === "Point"));

/** Those whose properties pass `test` (a function, or tags to match: { cuisine: "pizza" }). */
export const where = (fs, test) => fc(list(fs).filter(typeof test === "function" ? test : (f) => Object.entries(test).every(([k, v]) => [].concat(v).includes(f.properties?.[k]))));
