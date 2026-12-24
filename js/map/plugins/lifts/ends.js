// Base lifts and mid-mountain ones. A base lift is one you can start your
// day on: its bottom station has a car park, a bus stop or a station by it.
// The rest you reach on skis or by other lifts. (At Châtel every lift was
// within 175 m of a car park, or more than 500 m from one.)

import { matchRules } from "../../../shared/rules.js";

/** How near (m) the bottom station has to be to a way of arriving. */
export const ARRIVAL_RADIUS = 200;

/** Ways of arriving without skis: car parks anyone may use, bus stops, stations (js/shared/rules.js). */
export const ARRIVAL_RULES = [
  { amenity: "parking", access: { not: ["private", "no"] } },
  { highway: "bus_stop" },
  { public_transport: "platform", bus: "yes" },
  { railway: ["station", "halt"] },
];
export const isArrival = matchRules(ARRIVAL_RULES);

const ends = (g) => {
  const lines = g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : null;
  return lines ? [lines[0][0], lines.at(-1).at(-1)] : null;
};

// Metres, roughly (fine within a few km), on a plane around `o`.
const planar = (o) => {
  const kx = 111320 * Math.cos((o[1] * Math.PI) / 180), ky = 110540;
  return (p) => [(p[0] - o[0]) * kx, (p[1] - o[1]) * ky];
};
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function inRing(p, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}
/** Metres from `p` to a feature: a point, or a car park's outline (0 inside it). */
export function distanceTo(p, f) {
  const g = f.geometry;
  const xy = planar(p);
  const o = [0, 0];
  if (g.type === "Point") return Math.hypot(...xy(g.coordinates));
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : g.type === "LineString" ? [[g.coordinates]] : g.type === "MultiLineString" ? [g.coordinates] : [];
  let d = Infinity;
  for (const rings of polys) {
    const rs = rings.map((r) => r.map(xy));
    if (g.type.endsWith("Polygon") && inRing(o, rs[0])) return 0;
    for (const r of rs) for (let i = 1; i < r.length; i++) d = Math.min(d, segDist(o, r[i - 1], r[i]));
    if (rs[0].length === 1) d = Math.min(d, Math.hypot(...rs[0][0]));
  }
  return d;
}

// The arrivals by grid cell, made once per list: a state's worth (Utah: 30,000
// car parks, bus stops and stations, 217 lifts) took seconds measured each to each.
// An arrival within the radius of a point touches a cell of the box that far around it.
const CELL = 0.005; // degrees
const grids = new WeakMap();
const cellsOf = (b) => { const out = []; for (let x = Math.floor(b[0] / CELL); x <= Math.floor(b[2] / CELL); x++) for (let y = Math.floor(b[1] / CELL); y <= Math.floor(b[3] / CELL); y++) out.push(`${x},${y}`); return out; };
function gridOf(arrivals) {
  let grid = grids.get(arrivals);
  if (grid) return grid;
  grid = new Map();
  for (const a of arrivals) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const add = (c) => { if (typeof c[0] !== "number") return c.forEach(add); b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); };
    if (a.geometry?.coordinates) add(a.geometry.coordinates);
    if (!(b[0] <= b[2])) continue;
    for (const k of cellsOf(b)) { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(a); }
  }
  grids.set(arrivals, grid);
  return grid;
}
const nearby = (grid, p, radius) => {
  const dy = radius / 110000, dx = radius / (110000 * Math.max(0.01, Math.cos((p[1] * Math.PI) / 180))); // (a little over)
  const out = new Set();
  for (const k of cellsOf([p[0] - dx, p[1] - dy, p[0] + dx, p[1] + dy])) for (const a of grid.get(k) || []) out.add(a);
  return out;
};

/**
 * Which ends of a lift have a way of arriving near them: [first point,
 * last point] of its line, or null if it isn't a line. Which end is the
 * bottom is for isBase, from heights.
 */
export function arrivalsAtEnds(f, arrivals, radius = ARRIVAL_RADIUS) {
  const e = ends(f.geometry);
  if (!e) return null;
  const grid = gridOf(arrivals);
  const near = (p) => [...nearby(grid, p, radius)].some((a) => distanceTo(p, a) <= radius);
  return [near(e[0]), near(e[1])];
}

/**
 * Whether a lift is a base lift: a way of arriving by its bottom station.
 * `at`: arrivalsAtEnds. The bottom is the lower end, from heights where
 * known (NaN: not known), else the line's first point: OpenStreetMap draws
 * lifts uphill.
 */
export function isBase(at, startHeight = NaN, endHeight = NaN) {
  if (!at) return undefined;
  const endIsBottom = Number.isFinite(startHeight) && Number.isFinite(endHeight) && endHeight < startHeight;
  return endIsBottom ? at[1] : at[0];
}

/** A lift line's two ends, [first, last], to look up their heights. */
export const liftEnds = ends;
