// A big place's parts (#4): its neighbourhoods, offered to map instead of
// all of it ("cafés in Toronto" reads 77 MB and draws thousands). Pure
// functions, no DOM.
//
// The parts are OpenStreetMap's own outlines where they cover the place:
// admin boundaries below the place's level (Toronto's 158 neighbourhoods,
// Paris's 80 quartiers), or place areas (boundary=place, place=suburb |
// neighbourhood | quarter: Boston's). Of the sets that cover most of it,
// the one with the most parts. Where none does (Seattle maps its
// neighbourhoods as points), each point gets the part of the place nearer
// to it than to any other point: approximate outlines, said so.

import polygonClipping from "../vendor/polygon-clipping.js";
import { geometryArea } from "./measure.js";
import { inArea } from "./area.js";

/** A place is big when its tiles hold more than this (compressed): Boston, Seattle, Toronto; not Kitchener, Vancouver. */
export const BIG_BYTES = 30e6;
export const isBig = (bytes) => bytes > BIG_BYTES;

const MIN_PARTS = 4;
const MAX_PARTS = 250;
// Of the place, by area. Half: city boundaries often take in water
// (Boston's is about 54% land; its neighbourhoods cover 53% of it).
const MIN_COVER = 0.5;
const MIN_INSIDE = 0.6; // of a part, by area: else it's a neighbour's
const PLACE_KINDS = ["suburb", "neighbourhood", "quarter"]; // biggest first

const polys = (g) => (g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : []);
const multi = (coords) => (coords.length ? { type: "MultiPolygon", coordinates: coords } : null);
const clip = (g, outline) => multi(polygonClipping.intersection(polys(g), polys(outline)));
const refOf = (p) => `${p["@type"]?.[0] || "x"}${p["@id"]}`;

/** A geometry's [w, s, e, n]. */
export function bboxOf(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of polys(g)) for (const ring of poly) for (const [x, y] of ring) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

/**
 * The parts of a place to offer, from what a query of its box found.
 * @param {object} place  { osm: "r324211", ... }
 * @param {GeoJSON.Geometry} outline  the place's (Multi)Polygon
 * @param {number|null} level  the place's admin_level, if it's a boundary
 * @param {GeoJSON.Feature[]} features  admin boundaries, place areas and points in its box
 * @returns {{ parts: { osm, name, geometry, bbox, approx }[], from: string } | null}
 *   from: "admin 10", "place suburb", or "points suburb" (approximate)
 */
export function placeParts(place, outline, level, features) {
  const whole = geometryArea(outline);
  if (!whole) return null;
  const groups = new Map();
  for (const f of features) {
    const p = f.properties || {};
    if (!p.name || refOf(p) === place.osm || !/Polygon/.test(f.geometry?.type || "")) continue;
    let key = null;
    if (p["@type"] === "relation" && p.boundary === "administrative") {
      const l = Number(p.admin_level);
      if (level !== null && l > level && l <= 11) key = `admin ${l}`;
    } else if (p.boundary === "place" || PLACE_KINDS.includes(p.place)) key = `place ${p.place || "area"}`;
    if (!key) continue;
    const inside = clip(f.geometry, outline);
    if (!inside || geometryArea(inside) < MIN_INSIDE * geometryArea(f.geometry)) continue;
    if (!groups.has(key)) groups.set(key, []);
    const g = groups.get(key);
    if (!g.some((x) => x.osm === refOf(p))) g.push({ osm: refOf(p), name: p.name, geometry: inside, bbox: bboxOf(inside), approx: false });
  }
  let best = null;
  for (const [from, parts] of groups) {
    if (parts.length < MIN_PARTS || parts.length > MAX_PARTS) continue;
    const cover = parts.reduce((s, x) => s + geometryArea(x.geometry), 0) / whole;
    if (cover >= MIN_COVER && (!best || parts.length > best.parts.length)) best = { parts, from };
  }
  if (best) return best;
  // Points: the biggest kind there are enough of.
  for (const kind of PLACE_KINDS) {
    const seen = new Set();
    const points = features.filter((f) => {
      const p = f.properties || {};
      if (f.geometry?.type !== "Point" || p.place !== kind || !p.name || !inArea(f.geometry.coordinates, [outline])) return false;
      const k = f.geometry.coordinates.join();
      return !seen.has(k) && seen.add(k);
    });
    if (points.length < MIN_PARTS || points.length > MAX_PARTS) continue;
    const cells = nearestCells(points.map((f) => f.geometry.coordinates), outline);
    const parts = points.map((f, i) => cells[i] && { osm: refOf(f.properties), name: f.properties.name, geometry: cells[i], bbox: bboxOf(cells[i]), approx: true }).filter(Boolean);
    return { parts, from: `points ${kind}` };
  }
  return null;
}

/**
 * Each point's share of `outline`: what's nearer to it than to any other
 * point (a Voronoi cell, measured with longitude shrunk by the latitude's
 * cosine so distances are about right), clipped to the outline. null for a
 * point whose share is empty.
 */
export function nearestCells(points, outline) {
  const [w, s, e, n] = bboxOf(outline);
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const P = points.map(([x, y]) => [x * k, y]);
  const pad = Math.max(e - w, n - s);
  const frame = [[(w - pad) * k, s - pad], [(e + pad) * k, s - pad], [(e + pad) * k, n + pad], [(w - pad) * k, n + pad]];
  return P.map((a, i) => {
    let cell = frame;
    for (let j = 0; j < P.length && cell.length; j++) {
      if (j === i) continue;
      const b = P[j];
      const d = [b[0] - a[0], b[1] - a[1]];
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      cell = halfPlane(cell, (q) => (q[0] - m[0]) * d[0] + (q[1] - m[1]) * d[1]);
    }
    if (cell.length < 3) return null;
    const ring = [...cell, cell[0]].map(([x, y]) => [x / k, y]);
    return clip({ type: "Polygon", coordinates: [ring] }, outline);
  });
}

// A convex polygon cut to where side(q) <= 0 (Sutherland–Hodgman).
function halfPlane(poly, side) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const sp = side(p), sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}

/**
 * A part's outline, small enough to save with the map (for the approximate
 * ones, which OpenStreetMap doesn't have): rings simplified to `tol` degrees
 * (~10 m) and rounded to 5 decimals.
 */
export function simplifyShape(g, tol = 1e-4) {
  const r5 = (v) => Math.round(v * 1e5) / 1e5;
  const coords = polys(g).map((poly) => poly.map((ring) => {
    const s = douglasPeucker(ring, tol);
    return (s.length >= 4 ? s : ring).map(([x, y]) => [r5(x), r5(y)]);
  }));
  return coords.length === 1 ? { type: "Polygon", coordinates: coords[0] } : { type: "MultiPolygon", coordinates: coords };
}

function douglasPeucker(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, at = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = len ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / len : Math.hypot(px - ax, py - ay);
      if (d > max) { max = d; at = i; }
    }
    if (max > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
