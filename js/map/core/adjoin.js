// A place added to the area ("add oak openings preserve"), against the
// places there (issue #31): inside them (nothing to add), touching them (add
// it), or apart. Apart, there may be better things to add than it alone: a
// place next to the area that holds it (Electoral Area A, for UBC from
// Vancouver), or the smallest place holding both (Lucas County, for Oak
// Openings from Toledo). Outlines, parents and neighbours come from the
// boundary file (js/shared/boundaries.js). Pure apart from those reads.

import { boundaryOf } from "../../shared/boundaries.js";
import { inArea } from "../../shared/area.js";

// Outlines in the boundary file are simplified to about 10 m: places closer
// than this (about 50 m) touch.
export const TOUCH = 0.0005;
// Of the added place, this share inside the area: it's in the area already.
const INSIDE_SHARE = 0.95;
// A place to add instead is at most this many times the size of the area
// and the added place together: Lucas County is about 4 times Toledo and
// Oak Openings, Electoral Area A about 7 times Vancouver and UBC; not
// Metro Vancouver (about 24) or Michigan, for Toledo and Detroit.
export const MAX_GROWTH = 10;
// Outlines bigger than this (a coastal county) aren't fetched to test touching.
const MAX_BYTES = 512 * 1024;

const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
const isArea = (g) => g && (g.type === "Polygon" || g.type === "MultiPolygon");

export function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const poly of polys(g)) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
}

// A (Multi)Polygon's area, in square degrees of latitude.
export function areaOf(g) {
  let sum = 0;
  for (const poly of polys(g)) poly.forEach((ring, r) => {
    let a = 0;
    for (let i = 1; i < ring.length; i++) a += (ring[i - 1][0] - ring[i][0]) * (ring[i - 1][1] + ring[i][1]);
    const k = Math.cos((ring[0][1] * Math.PI) / 180);
    sum += (r === 0 ? 1 : -1) * Math.abs(a / 2) * k;
  });
  return sum;
}

/** Share of a (Multi)Polygon inside the area (a list of them), on a 15×15 grid over its box. */
export function shareInside(g, area) {
  const [w, s, e, n] = boxOf(g);
  let all = 0, inside = 0;
  const own = [g]; // one array: inArea indexes it once
  for (let i = 0.5; i < 15; i++) for (let j = 0.5; j < 15; j++) {
    const p = [w + ((e - w) * i) / 15, s + ((n - s) * j) / 15];
    if (!inArea(p, own)) continue;
    all++;
    if (inArea(p, area)) inside++;
  }
  return all ? inside / all : 0;
}

// Segments of a geometry's rings within a box, as [x1, y1, x2, y2].
function segmentsIn(g, [w, s, e, n]) {
  const out = [];
  for (const poly of polys(g)) for (const ring of poly) {
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
      if (Math.max(x1, x2) < w || Math.min(x1, x2) > e || Math.max(y1, y2) < s || Math.min(y1, y2) > n) continue;
      out.push([x1, y1, x2, y2]);
    }
  }
  return out;
}

function pointSegment(px, py, [x1, y1, x2, y2], k) {
  const dx = (x2 - x1) * k, dy = y2 - y1;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, (((px - x1) * k) * dx + (py - y1) * dy) / len)) : 0;
  return Math.hypot((px - x1) * k - t * dx, py - y1 - t * dy);
}

function crosses([ax, ay, bx, by], [cx, cy, dx, dy]) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return o(ax, ay, bx, by, cx, cy) !== o(ax, ay, bx, by, dx, dy) && o(cx, cy, dx, dy, ax, ay) !== o(cx, cy, dx, dy, bx, by);
}

/**
 * Do two (Multi)Polygons overlap or come within `tol` degrees (of latitude)
 * of each other?
 */
export function touches(a, b, tol = TOUCH) {
  const [aw, as, ae, an] = boxOf(a), [bw, bs, be, bn] = boxOf(b);
  const k = Math.cos((((as + an) / 2) * Math.PI) / 180);
  const lonTol = tol / k;
  const box = [Math.max(aw, bw) - lonTol, Math.max(as, bs) - tol, Math.min(ae, be) + lonTol, Math.min(an, bn) + tol];
  if (box[0] > box[2] || box[1] > box[3]) return false;
  const sa = segmentsIn(a, box), sb = segmentsIn(b, box);
  // One inside the other, or overlapping: a vertex of one inside the other.
  if (sa.some(([x, y]) => inArea([x, y], [b])) || sb.some(([x, y]) => inArea([x, y], [a]))) return true;
  for (const p of sa) {
    const pw = Math.min(p[0], p[2]) - lonTol, pe = Math.max(p[0], p[2]) + lonTol, ps = Math.min(p[1], p[3]) - tol, pn = Math.max(p[1], p[3]) + tol;
    for (const q of sb) {
      if (Math.max(q[0], q[2]) < pw || Math.min(q[0], q[2]) > pe || Math.max(q[1], q[3]) < ps || Math.min(q[1], q[3]) > pn) continue;
      if (crosses(p, q)) return true;
      if (Math.min(pointSegment(p[0], p[1], q, k), pointSegment(p[2], p[3], q, k), pointSegment(q[0], q[1], p, k), pointSegment(q[2], q[3], p, k)) <= tol) return true;
    }
  }
  return false;
}

const asPlace = (osm, f) => {
  const bbox = boxOf(f.geometry);
  return { osm, name: f.properties.name_en || f.properties.name, kind: f.properties.kind || "", bbox, geometry: f.geometry };
};
// The ids of the places in one of a feature's lists (parents, neighbours: summaries of them).
const list = (f, key) => (f.properties[key] ?? []).map((p) => p.osm);

/**
 * Where `added` (a place-index entry: { osm }) lies against the area's
 * `places`: { where: "inside" | "touching" }, or { where: "apart", bridge,
 * container, geometry (its outline) }, each of the first two null or a
 * place ({ osm, name, kind, bbox, geometry }):
 * `bridge` holds `added` and touches the area; `container` holds both; each
 * at most MAX_GROWTH times the size of the area and `added` together. Null when the boundary file
 * hasn't got them all (a place known only as a point): add it as before.
 * Throws when the file can't be read.
 */
export async function placement(added, places, opts = {}) {
  const [f, ...own] = await Promise.all([added, ...places].map((p) => boundaryOf(p.osm, opts)));
  if (!isArea(f?.geometry) || own.some((o) => !isArea(o?.geometry))) return null;
  const area = own.map((o) => o.geometry);
  if (shareInside(f.geometry, area) >= INSIDE_SHARE) return { where: "inside" };
  const have = new Set(places.map((p) => p.osm));
  const neighbours = new Set(own.flatMap((o) => list(o, "neighbours")));
  if (neighbours.has(added.osm) || area.some((g) => touches(f.geometry, g))) return { where: "touching" };

  const theirParents = own.map((o) => list(o, "parents"));
  const limit = MAX_GROWTH * [f.geometry, ...area].reduce((t, g) => t + areaOf(g), 0);
  const small = (c) => isArea(c?.geometry) && areaOf(c.geometry) <= limit;
  let bridge = null, container = null;
  for (const osm of list(f, "parents")) {
    if (have.has(osm)) continue;
    if (theirParents.every((ps) => ps.includes(osm))) {
      const c = await boundaryOf(osm, opts);
      if (small(c)) container = asPlace(osm, c);
      break; // anything above holds more still
    }
    if (bridge) continue;
    const c = await boundaryOf(osm, { ...opts, maxBytes: MAX_BYTES });
    if (small(c) && (neighbours.has(osm) || area.some((g) => touches(c.geometry, g)))) bridge = asPlace(osm, c);
  }
  return { where: "apart", bridge, container, geometry: f.geometry };
}
