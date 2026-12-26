// Lengths and areas of features, measured from their shapes (OSM doesn't tag
// them), for the popup: a line's length, a whole run's (js/shared/joined.js), an
// area's size.

import { toCell, fromCell } from "../goblin/codec.js";
import { fromReader } from "./area.js";

const R = 6371008.8; // mean Earth radius, m
const rad = (d) => (d * Math.PI) / 180;

/** Metres along a line of [lon, lat] points. */
export function lineLength(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    const [lon1, lat1] = points[i - 1];
    const [lon2, lat2] = points[i];
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    m += 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return m;
}

// Square metres inside a ring (spherical excess, as GIS tools measure it).
function ringArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[i + 1];
    s += rad(lon2 - lon1) * (2 + Math.sin(rad(lat1)) + Math.sin(rad(lat2)));
  }
  return Math.abs((s * R * R) / 2);
}

/** A geometry's length in metres (lines), or 0. */
export function geometryLength(g) {
  if (g?.type === "LineString") return lineLength(g.coordinates);
  if (g?.type === "MultiLineString") return g.coordinates.reduce((m, l) => m + lineLength(l), 0);
  return 0;
}

/** A geometry's area in square metres (polygons, less their holes), or 0. */
export function geometryArea(g) {
  const polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
  return polys.reduce((m, [outer, ...holes]) => m + ringArea(outer) - holes.reduce((h, r) => h + ringArea(r), 0), 0);
}

/**
 * Sets _length (m) on lines and _area (m²) on areas; a line that's a piece
 * of a joined whole (js/shared/joined.js _joined) also gets _wholeLength, the
 * whole's: its route relation's or its pieces' together, the longer.
 * Parts of a way cut at the area's outline count once, whole.
 */
export function measure(fc) {
  const pre = presets.get(fc?.features);
  if (pre && fits(pre, fc.features)) return applyMeasures(fc, pre);
  const byRef = new Map(); // way -> its parts
  for (const f of fc?.features || []) {
    const p = f.properties;
    if (!p) continue;
    delete p._length; delete p._area; delete p._wholeLength;
    const k = `${p["@type"]}/${p["@id"]}`;
    if (!byRef.has(k)) byRef.set(k, []);
    byRef.get(k).push(f);
  }
  const lengthOf = new Map(); // way -> its whole length
  for (const [k, parts] of byRef) {
    // (A coarse outline's length is short of its shape's: the build's "@length", #948.)
    const built = parts[0].properties["@coarse"] !== undefined && +parts[0].properties["@length"];
    const len = built || parts.reduce((m, f) => m + geometryLength(f.geometry), 0);
    // (A coarse outline's, #905: its shape's, the build's "@size".)
    const size = parts[0].properties["@coarse"] !== undefined && +parts[0].properties["@size"];
    const area = size || parts.reduce((m, f) => m + geometryArea(f.geometry), 0);
    if (len) { lengthOf.set(k, len); for (const f of parts) f.properties._length = len; }
    if (area) for (const f of parts) f.properties._area = area;
  }
  const groups = new Map(); // group -> ways in it
  for (const [k, parts] of byRef) {
    for (const g of (parts[0].properties._joined || "").trim().split(" ").filter(Boolean)) {
      if (!groups.has(g)) groups.set(g, new Set());
      groups.get(g).add(k);
    }
  }
  const whole = new Map();
  for (const [g, refs] of groups) {
    // Its route relation's length, or its pieces' together, the longer: a
    // relation may hold only part of the run (Les Combes, Châtel).
    const rel = Math.max(0, ...[...refs].filter((k) => k.startsWith("relation/")).map((k) => lengthOf.get(k) || 0));
    const pieces = [...refs].filter((k) => !k.startsWith("relation/")).reduce((m, k) => m + (lengthOf.get(k) || 0), 0);
    whole.set(g, Math.max(rel, pieces));
  }
  for (const parts of byRef.values()) {
    const gs = (parts[0].properties._joined || "").trim().split(" ").filter(Boolean);
    // (A stretch two runs share: its own length only.)
    if (gs.length === 1 && whole.get(gs[0])) for (const f of parts) f.properties._wholeLength = whole.get(gs[0]);
  }
  return fc;
}

// Measures worked out where the layer was read (js/goblin/worker.js, #1145), by the features
// they're for: used while those are what measure reads (keyOf, and _joined), the same shapes
// (js/shared/area.js fromReader) in the same order; else measure works them out.
const presets = new WeakMap();
const keyOf = (p = {}) => `${p["@type"]}/${p["@id"]}|${p._joined ?? ""}|${p["@coarse"] ?? ""}|${p["@length"] ?? ""}|${p["@size"] ?? ""}`;
const fits = (pre, features) => pre.keys.length === features.length && features.every((f, i) => keyOf(f.properties) === pre.keys[i] && (!f.geometry || fromReader(f.geometry)));
function applyMeasures(fc, { length, area, whole }) {
  fc.features.forEach((f, i) => {
    const p = f.properties;
    if (!p) return;
    delete p._length; delete p._area; delete p._wholeLength;
    if (length[i] != null) p._length = length[i];
    if (area[i] != null) p._area = area[i];
    if (whole[i] != null) p._wholeLength = whole[i];
  });
  return fc;
}

/** In the worker: a layer's measures (measure, on these features, which it changes), to send. */
export function measuresOf(features) {
  measure({ features });
  return {
    keys: features.map((f) => keyOf(f.properties)),
    length: features.map((f) => f.properties?._length ?? null),
    area: features.map((f) => f.properties?._area ?? null),
    whole: features.map((f) => f.properties?._wholeLength ?? null),
  };
}

/** On the page: the worker's measures (measuresOf) for these features, for measure. */
export function presetMeasures(fc, measures) {
  if (measures && fc?.features) presets.set(fc.features, measures);
  return fc;
}

/** "850 m", "1.2 km", "12 km". */
export function formatLength(m) {
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} m`;
  return `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;
}

/** "850 m²", "0.023 km²", "4.1 km²". */
export function formatArea(m2) {
  // (In km², but m² for what's under 10,000 m², a block's lot or a building, which would
  // be a row of zeros: #1065. Two digits that count under 1 km², one decimal under 10.)
  if (m2 < 10000) return `${(Math.round(m2 / 10) * 10 || Math.round(m2)).toLocaleString("en")} m²`;
  const k = m2 / 1e6;
  if (k < 1) return `${Number(k.toPrecision(2))} km²`;
  return `${k < 10 ? k.toFixed(1) : Math.round(k).toLocaleString("en")} km²`;
}

const pointsOf = (g, out = []) => {
  if (g.type === "Point") out.push(g.coordinates);
  else if (g.type === "MultiPoint" || g.type === "LineString") out.push(...g.coordinates);
  else if (g.type === "MultiLineString" || g.type === "Polygon") for (const l of g.coordinates) out.push(...l);
  else if (g.type === "MultiPolygon") for (const p of g.coordinates) for (const r of p) out.push(...r);
  else if (g.type === "GeometryCollection") for (const x of g.geometries) pointsOf(x, out);
  return out;
};
// A point on the tile grid (js/goblin/codec.js toCell), as the build puts label points.
const grid = (p) => fromCell(...toCell(p));
/** A shape's label point (#582, goblin-rs geometry.rs label_point, to the bit): inside an
 *  area (the middle of the widest span of the scanline through its middle), on a line
 *  (halfway along it), on the tile grid, as the build gives a feature that keeps no shape. Null:
 *  no points. */
export function labelPoint(g) {
  if (g.type === "Point") return grid(g.coordinates);
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null;
  if (polys?.length && polys.every((p) => p[0]?.length)) {
    // (The first of the longest outer rings.)
    let outer = polys[0];
    for (const p of polys.slice(1)) if (p[0].length > outer[0].length) outer = p;
    let s = Infinity, n = -Infinity;
    for (const r of outer) for (const [, y] of r) { if (y < s) s = y; if (y > n) n = y; }
    const y = (grid([0, s])[1] + grid([0, n])[1]) / 2;
    const xs = [];
    for (const ring of outer) for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
      if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    }
    xs.sort((a, b) => a - b);
    let best = null;
    for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
    if (best) return grid([(best[0] + best[1]) / 2, y]);
  }
  const mid = midway(g);
  if (mid) return mid;
  const pts = pointsOf(g);
  if (!pts.length) return null;
  return grid(pts[Math.floor(pts.length / 2)]);
}
// Halfway along a shape's lines, by length, one after another: not their middle point, which
// a point more or fewer moves (#933). By their cells, whole numbers, so goblin-rs's (geometry.rs
// midway) is the same to the bit; Mercator's lengths, near enough for a middle. Null: no line
// with a length.
function midway(g) {
  const lines = [];
  const take = (x) => {
    if (x.type === "LineString") lines.push(x.coordinates.map(toCell));
    else if (x.type === "MultiLineString") for (const l of x.coordinates) lines.push(l.map(toCell));
    else if (x.type === "GeometryCollection") x.geometries.forEach(take);
  };
  take(g);
  const len = ([ax, ay], [bx, by]) => Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
  let all = 0;
  for (const l of lines) for (let i = 1; i < l.length; i++) all += len(l[i - 1], l[i]);
  if (!all) return null;
  let left = all / 2;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const n = len(l[i - 1], l[i]);
    if (n && left <= n) {
      const [ax, ay] = l[i - 1], [bx, by] = l[i], t = left / n;
      return fromCell(Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t));
    }
    left -= n;
  }
  return null; // (never: the lengths add up to twice what's left)
}
