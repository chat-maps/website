// The SQL page's geometry functions (tables.js registers them), on GeoJSON as the tables
// give it (geom: a point; pois' shape: a feature's own): metres and square metres as the
// map measures them (js/core/measure.js), a centre, whether two shapes meet, and many
// shapes as one.
import { lineLength, geometryArea } from "../core/measure.js";

/** A GeoJSON string (or object) as a geometry, or null. */
export function parse(v) {
  if (v == null) return null;
  if (typeof v === "object") return v;
  try { const g = JSON.parse(v); return g && typeof g.type === "string" ? g : null; } catch { return null; }
}

// A geometry's parts: points, lines (lists of points), polygons (lists of rings).
function partsOf(g, out = { points: [], lines: [], polys: [] }) {
  if (!g) return out;
  const c = g.coordinates;
  if (g.type === "Point") out.points.push(c);
  else if (g.type === "MultiPoint") out.points.push(...c);
  else if (g.type === "LineString") out.lines.push(c);
  else if (g.type === "MultiLineString") out.lines.push(...c);
  else if (g.type === "Polygon") out.polys.push(c);
  else if (g.type === "MultiPolygon") out.polys.push(...c);
  else if (g.type === "GeometryCollection") for (const x of g.geometries || []) partsOf(x, out);
  return out;
}

/** Metres along a line, or round a polygon's rings (its holes' too); a point's: 0. */
export function length(g) {
  const { lines, polys } = partsOf(g);
  return lines.reduce((m, l) => m + lineLength(l), 0) + polys.reduce((m, rings) => m + rings.reduce((k, r) => k + lineLength(r), 0), 0);
}

/** Square metres of a polygon, less its holes; a line's or a point's: 0. */
export function area(g) {
  const { polys } = partsOf(g);
  return polys.length ? geometryArea({ type: "MultiPolygon", coordinates: polys }) : 0;
}

/** A shape's centre, as a Point: a polygon's by area, else a line's by length, else its
 *  points' mean (in degrees: near enough for a city's shapes). null: none. */
export function centroid(g) {
  const { points, lines, polys } = partsOf(g);
  let x = 0, y = 0, w = 0;
  const ring = (r, sign) => {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [x0, y0] = r[j], [x1, y1] = r[i], k = (x0 * y1 - x1 * y0) * sign;
      x += (x0 + x1) * k; y += (y0 + y1) * k; w += 3 * k;
    }
  };
  for (const [outer, ...holes] of polys) {
    const s = Math.sign(signed(outer)) || 1;
    ring(outer, s);
    for (const h of holes) ring(h, -(Math.sign(signed(h)) || 1));
  }
  if (!w) for (const l of lines) for (let i = 1; i < l.length; i++) {
    const k = lineLength([l[i - 1], l[i]]);
    x += ((l[i - 1][0] + l[i][0]) / 2) * k; y += ((l[i - 1][1] + l[i][1]) / 2) * k; w += k;
  }
  if (!w) for (const p of points) { x += p[0]; y += p[1]; w++; }
  if (!w && lines.length) { [x, y] = lines[0][0]; w = 1; } // (a line of one spot)
  return w ? { type: "Point", coordinates: [+(x / w).toFixed(6), +(y / w).toFixed(6)] } : null;
}
const signed = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; };

// Whether a point is in a polygon (its rings, even-odd: holes are out).
function inPoly([x, y], rings) {
  let odd = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}
// Whether segments ab and cd meet (touching counts).
function cross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const on = (p, q, r) => Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  const [o1, o2, o3, o4] = [o(a, b, c), o(a, b, d), o(c, d, a), o(c, d, b)];
  if (o1 !== o2 && o3 !== o4) return true;
  return (!o1 && on(a, b, c)) || (!o2 && on(a, b, d)) || (!o3 && on(c, d, a)) || (!o4 && on(c, d, b));
}
const boxOf = ({ points, lines, polys }) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = ([x, y]) => { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; };
  points.forEach(add); lines.forEach((l) => l.forEach(add)); polys.forEach((rs) => rs.forEach((r) => r.forEach(add)));
  return b;
};

/** Whether two shapes meet: share a point, cross, or one is (partly) in the other. */
export function intersects(a, b) {
  const A = partsOf(a), B = partsOf(b);
  const ba = boxOf(A), bb = boxOf(B);
  if (ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3]) return false;
  const segs = (P) => [...P.lines, ...P.polys.flat()].flatMap((l) => l.slice(1).map((p, i) => [l[i], p]));
  const vertices = (P) => [...P.points, ...P.lines.flat(), ...P.polys.flatMap((rs) => rs[0] || [])];
  // One's point or vertex in the other's polygon, or on its edge; or edges that cross.
  for (const [P, Q] of [[A, B], [B, A]]) for (const v of vertices(P)) if (Q.polys.some((rs) => inPoly(v, rs))) return true;
  const sa = segs(A), sb = segs(B);
  for (const [p, q] of sa) for (const [r, s] of sb) if (cross(p, q, r, s)) return true;
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  for (const [P, segsQ, Q] of [[A, sb, B], [B, sa, A]]) for (const p of P.points) if (Q.points.some((q) => same(p, q)) || segsQ.some(([r, s]) => cross(p, p, r, s))) return true;
  return false;
}

/** Shapes as one: MultiPoint, MultiLineString or MultiPolygon if all of a kind, else a
 *  GeometryCollection; null: none. */
export function collect(shapes) {
  const gs = shapes.map(parse).filter(Boolean);
  if (!gs.length) return null;
  const P = { points: [], lines: [], polys: [] };
  for (const g of gs) partsOf(g, P);
  const kinds = [P.points, P.lines, P.polys].filter((x) => x.length).length;
  if (kinds > 1) return { type: "GeometryCollection", geometries: gs };
  if (P.polys.length) return { type: "MultiPolygon", coordinates: P.polys };
  if (P.lines.length) return { type: "MultiLineString", coordinates: P.lines };
  return { type: "MultiPoint", coordinates: P.points };
}

