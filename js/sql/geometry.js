// The SQL page's geometry functions (tables.js registers them), on GeoJSON as the tables
// give it (geom: a point; pois' shape: a feature's own): metres and square metres as the
// map measures them (js/shared/measure.js), a centre, whether two shapes meet, many
// shapes as one, and a shape's convex hull.
import { lineLength, geometryArea } from "../shared/measure.js";
import { fromBin, intsOf } from "./shapebin.js";

/** A GeoJSON string (or object, or a shape_bin's bytes) as a geometry, or null. */
export function parse(v) {
  if (v == null) return null;
  if (v instanceof Uint8Array) return fromBin(intsOf(v));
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

// A polygon's rings made quick to test points against (as intersects' inPoly, even-odd):
// their edges in horizontal bands, each edge in the bands it spans.
function bandsOf(rings) {
  const edges = [];
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] !== r[j][1]) edges.push(r[i][0], r[i][1], r[j][0], r[j][1]);
  let s = Infinity, n = -Infinity;
  for (let k = 1; k < edges.length; k += 2) { if (edges[k] < s) s = edges[k]; if (edges[k] > n) n = edges[k]; }
  const nb = Math.max(1, Math.min(512, edges.length >> 2)), h = (n - s) / nb || 1;
  const bands = Array.from({ length: nb }, () => []);
  for (let e = 0; e < edges.length; e += 4) {
    const lo = Math.min(edges[e + 1], edges[e + 3]), hi = Math.max(edges[e + 1], edges[e + 3]);
    for (let b = Math.max(0, Math.floor((lo - s) / h)); b <= Math.min(nb - 1, Math.floor((hi - s) / h)); b++) bands[b].push(e);
  }
  return { edges, bands, s, h };
}
function inBands([x, y], { edges, bands, s, h }) {
  const b = Math.floor((y - s) / h);
  if (b < 0 || b >= bands.length) return false;
  let odd = false;
  for (const e of bands[b]) {
    const xi = edges[e], yi = edges[e + 1], xj = edges[e + 2], yj = edges[e + 3];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}

/** A shape made quick to test many others against with intersectsPrepared (a place's
 *  outline, tested against each row's shape): its polygons in bands, its edges in a grid. */
export function prepared(b) {
  const B = partsOf(b), box = boxOf(B);
  const segs = [...B.lines, ...B.polys.flat()].flatMap((l) => l.slice(1).map((p, i) => [l[i], p]));
  const verts = [...B.points, ...B.lines.flat(), ...B.polys.flatMap((rs) => rs[0] || [])];
  // (About a few edges a cell: Waterloo's ~3,000 in 32 x 32.)
  const g = Math.max(1, Math.min(128, Math.round(Math.sqrt(segs.length / 2)))), cw = (box[2] - box[0]) / g || 1, ch = (box[3] - box[1]) / g || 1;
  const cell = (x, y) => [Math.min(g - 1, Math.max(0, Math.floor((x - box[0]) / cw))), Math.min(g - 1, Math.max(0, Math.floor((y - box[1]) / ch)))];
  const grid = Array.from({ length: g * g }, () => []);
  segs.forEach(([p, q], k) => {
    const [x0, y0] = cell(Math.min(p[0], q[0]), Math.min(p[1], q[1])), [x1, y1] = cell(Math.max(p[0], q[0]), Math.max(p[1], q[1]));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) grid[y * g + x].push(k);
  });
  return { B, box, segs, verts, polys: B.polys.map(bandsOf), grid, g, cell, seen: new Uint32Array(segs.length), stamp: 0 };
}

/** intersects(a, b), b prepared (prepared(b)): the same answer, its edges found by its grid,
 *  its polygons' points by their bands, not each against all. */
export function intersectsPrepared(a, P) {
  const A = partsOf(a), ba = boxOf(A), bb = P.box;
  if (ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3]) return false;
  const vertsA = [...A.points, ...A.lines.flat(), ...A.polys.flatMap((rs) => rs[0] || [])];
  for (const v of vertsA) if (P.polys.some((q) => inBands(v, q))) return true;
  if (A.polys.length) {
    for (const v of P.verts) if (v[0] >= ba[0] && v[0] <= ba[2] && v[1] >= ba[1] && v[1] <= ba[3] && A.polys.some((rs) => inPoly(v, rs))) return true;
  }
  // (B's edges near each of A's: the grid's cells A's edge's box covers, each edge once.)
  const near = (p, q, test) => {
    const [x0, y0] = P.cell(Math.min(p[0], q[0]), Math.min(p[1], q[1])), [x1, y1] = P.cell(Math.max(p[0], q[0]), Math.max(p[1], q[1]));
    const st = ++P.stamp === 0xffffffff ? (P.seen.fill(0), (P.stamp = 1)) : P.stamp;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (const k of P.grid[y * P.g + x]) {
      if (P.seen[k] === st) continue;
      P.seen[k] = st;
      if (test(P.segs[k])) return true;
    }
    return false;
  };
  const sa = [...A.lines, ...A.polys.flat()].flatMap((l) => l.slice(1).map((p, i) => [l[i], p]));
  for (const [p, q] of sa) if (near(p, q, ([r, s]) => cross(p, q, r, s))) return true;
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  for (const p of A.points) if (P.B.points.some((q) => same(p, q)) || near(p, p, ([r, s]) => cross(p, p, r, s))) return true;
  for (const p of P.B.points) if (A.points.some((q) => same(p, q)) || sa.some(([r, s]) => cross(p, p, r, s))) return true;
  return false;
}

/** Metres between two shapes, at their nearest (0: they meet): a point's, a line's or an
 *  area's edge. In local metres about their middle (equirectangular: near enough for a
 *  city or a route; two points apart are haversine's, distance()'s own). null: either empty. */
export function distance(a, b) {
  const A = partsOf(a), B = partsOf(b);
  const segs = (P) => [...P.points.map((p) => [p, p]), ...[...P.lines, ...P.polys.flat()].flatMap((l) => (l.length === 1 ? [[l[0], l[0]]] : l.slice(1).map((p, i) => [l[i], p])))];
  const sa = segs(A), sb = segs(B);
  if (!sa.length || !sb.length) return null;
  if (intersects(a, b)) return 0;
  const ba = boxOf(A), bb = boxOf(B), lat0 = (Math.min(ba[1], bb[1]) + Math.max(ba[3], bb[3])) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const xy = ([x, y]) => [x * kx, y * ky];
  const pa = sa.map(([p, q]) => [xy(p), xy(q)]), pb = sb.map(([p, q]) => [xy(p), xy(q)]);
  // A point's to a segment's nearest.
  const toSeg = ([x, y], [[x0, y0], [x1, y1]]) => {
    const dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l)) : 0;
    return Math.hypot(x - x0 - t * dx, y - y0 - t * dy);
  };
  // (Segments that don't cross: nearest at one's end.)
  let best = Infinity;
  for (const s of pa) for (const t of pb) best = Math.min(best, toSeg(s[0], t), toSeg(s[1], t), toSeg(t[0], s), toSeg(t[1], s));
  return best;
}

/** Whether two shapes are at most `metres` apart (distance's; their boxes first). */
export function dwithin(a, b, metres) {
  const A = partsOf(a), B = partsOf(b), ba = boxOf(A), bb = boxOf(B);
  if (!Number.isFinite(ba[0]) || !Number.isFinite(bb[0])) return null;
  const lat = Math.max(Math.abs(ba[1]), Math.abs(ba[3]), Math.abs(bb[1]), Math.abs(bb[3]));
  const dy = metres / 110540, dx = metres / (111320 * Math.max(0.01, Math.cos((Math.min(89.9, lat) * Math.PI) / 180)));
  if (ba[0] > bb[2] + dx || bb[0] > ba[2] + dx || ba[1] > bb[3] + dy || bb[1] > ba[3] + dy) return false;
  return distance(a, b) <= metres;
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

/** A shape's convex hull (#825): the smallest convex polygon holding every point of it, its
 *  ring anticlockwise from its westmost (then southmost) point; a LineString of two points,
 *  or a Point of one, when its points are in a line or the same; null: none. On lon and lat
 *  as given (Andrew's monotone chain): near enough for a city's or a region's shapes. */
export function hull(g) {
  const { points, lines, polys } = partsOf(g);
  // (A polygon's holes are inside its outer ring: not needed.)
  return hullOf([...points, ...lines.flat(), ...polys.flatMap((rs) => rs[0] || [])]);
}
/** Of n points (xs[i], ys[i]), as [lon, lat]s, those not strictly inside the octagon of their
 *  extremes (least and most x, y, x + y, x - y): the hull's points are among them. */
export function outerOnly(xs, ys, n) {
  if (n < 64) { const out = new Array(n); for (let i = 0; i < n; i++) out[i] = [xs[i], ys[i]]; return out; }
  // (The extremes: of x, x + y, y, y - x, -x, -(x + y), -y, x - y: anticlockwise round.)
  const best = new Int32Array(8), at = new Float64Array(8).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], v = [x, x + y, y, y - x, -x, -x - y, -y, x - y];
    for (let j = 0; j < 8; j++) if (v[j] > at[j]) { at[j] = v[j]; best[j] = i; }
  }
  const oct = [];
  for (const i of best) if (!oct.length || oct[oct.length - 1] !== i) oct.push(i);
  if (oct.length > 1 && oct[0] === oct[oct.length - 1]) oct.pop();
  const out = [];
  if (oct.length < 3) { for (let i = 0; i < n; i++) out.push([xs[i], ys[i]]); return out; }
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    let inside = true;
    for (let j = 0; j < oct.length && inside; j++) {
      const a = oct[j], b = oct[(j + 1) % oct.length];
      // (Strictly left of each edge, anticlockwise: inside. On an edge: kept.)
      if ((xs[b] - xs[a]) * (y - ys[a]) - (ys[b] - ys[a]) * (x - xs[a]) <= 0) inside = false;
    }
    if (!inside) out.push([x, y]);
  }
  return out;
}

/** The convex hull of these [lon, lat] points, as hull() says it. */
export function hullOf(points) {
  const all = points.filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]));
  const ps = all.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
  if (!ps.length) return null;
  if (ps.length === 1) return { type: "Point", coordinates: ps[0] };
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const ring = [...half(ps), ...half([...ps].reverse())];
  if (ring.length < 3) return { type: "LineString", coordinates: [ps[0], ps[ps.length - 1]] };
  return { type: "Polygon", coordinates: [[...ring, ring[0]]] };
}

// road_length: a road's length counted once where it's drawn as two (a divided road's
// two one-way carriageways, side by side). Its lines are cut into pieces of about STEP
// metres; a piece with a twin, a piece of another of its lines running alongside it
// (near parallel, overlapping it along the road, and at most TWIN_MAX metres across, or on top
// of it), counts as a share: half with one twin, a third with two. Tags aren't needed,
// only the shapes. (The next piece along, end to end, doesn't overlap: not a twin.)
const STEP = 10, TWIN_MAX = 40, TWIN_COS = Math.cos((30 * Math.PI) / 180); // (30°: a median's lens, at a crossing)

/** Metres along a road's lines, a stretch drawn twice side by side counted once. */
export function roadLength(g) {
  const { lines, polys } = partsOf(g);
  const all = [...lines, ...polys.flat()];
  if (!all.length) return 0;
  // Local metres about the first point (equirectangular: near enough for one road).
  const [lon0, lat0] = all[0][0], kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const pieces = []; // [x, y, ux, uy, metres, line, local length]
  all.forEach((l, li) => {
    for (let i = 1; i < l.length; i++) {
      const x0 = (l[i - 1][0] - lon0) * kx, y0 = (l[i - 1][1] - lat0) * ky, x1 = (l[i][0] - lon0) * kx, y1 = (l[i][1] - lat0) * ky;
      const d = Math.hypot(x1 - x0, y1 - y0);
      if (!d) continue;
      const n = Math.ceil(d / STEP), m = lineLength([l[i - 1], l[i]]) / n;
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        pieces.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, (x1 - x0) / d, (y1 - y0) / d, m, li, d / n]);
      }
    }
  });
  const cell = (x, y) => `${Math.floor(x / TWIN_MAX)},${Math.floor(y / TWIN_MAX)}`;
  const grid = new Map();
  for (const p of pieces) { const c = cell(p[0], p[1]); (grid.get(c) || grid.set(c, []).get(c)).push(p); }
  let total = 0;
  for (const p of pieces) {
    const [x, y, ux, uy, m, li, len] = p, cx = Math.floor(x / TWIN_MAX), cy = Math.floor(y / TWIN_MAX), twins = new Set();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of grid.get(`${cx + i},${cy + j}`) || []) {
      if (q[5] === li || twins.has(q[5])) continue;
      if (Math.abs(ux * q[2] + uy * q[3]) < TWIN_COS) continue;
      const dx = q[0] - x, dy = q[1] - y, along = Math.abs(dx * ux + dy * uy), across = Math.abs(dy * ux - dx * uy);
      if (along < (len + q[6]) / 2 - 0.5 && across <= TWIN_MAX) twins.add(q[5]);
    }
    total += m / (1 + twins.size);
  }
  return total;
}

/** The parts of box a polygon meets, as boxes [w, s, e, n] to read in place of the whole
 *  box (a place's outline, much of its box outside it): the cells of a k by k grid its
 *  edges pass through or its inside holds (has: a point's test, the polygon's), each row's
 *  next to each other as one box. */
export function cover(g, [w, s, e, n], has, k = 16) {
  const dx = (e - w) / k || 1e-9, dy = (n - s) / k || 1e-9, on = new Uint8Array(k * k);
  // (Each edge row by row, every cell it crosses there: points along it skipped a cell whose
  // corner it clips, and the places in that, #1064. A cell on its line, both sides: EDGE.)
  const EDGE = 1e-6, at = (v) => Math.min(k - 1, Math.max(0, Math.floor(v)));
  const { polys } = partsOf(g);
  for (const rings of polys) for (const r of rings) for (let a = 1; a < r.length; a++) {
    // (In cells, from the lower end up.)
    const p = r[a - 1][1] <= r[a][1] ? a - 1 : a, q = 2 * a - 1 - p;
    const x0 = (r[p][0] - w) / dx, y0 = (r[p][1] - s) / dy, x1 = (r[q][0] - w) / dx, y1 = (r[q][1] - s) / dy;
    const xAt = (y) => (y <= y0 ? x0 : y >= y1 ? x1 : x0 + ((x1 - x0) * (y - y0)) / (y1 - y0));
    for (let j = at(y0 - EDGE), last = at(y1 + EDGE); j <= last; j++) {
      const flat = y1 - y0 < EDGE, u = flat ? x0 : xAt(j), v = flat ? x1 : xAt(j + 1);
      for (let i = at(Math.min(u, v) - EDGE), to = at(Math.max(u, v) + EDGE); i <= to; i++) on[j * k + i] = 1;
    }
  }
  const out = [];
  for (let j = 0; j < k; j++) {
    let from = -1;
    for (let i = 0; i <= k; i++) {
      const c = i < k && (on[j * k + i] || has([w + (i + 0.5) * dx, s + (j + 0.5) * dy]));
      if (c && from < 0) from = i;
      if (!c && from >= 0) { out.push([w + from * dx, s + j * dy, w + i * dx, s + (j + 1) * dy]); from = -1; }
    }
  }
  return { boxes: out, cells: out.reduce((m, b) => m + Math.round((b[2] - b[0]) / dx), 0), of: k * k };
}

// The k nearest of what read(r) finds (rows with p, [lon, lat]: at least those within r
// metres of pt), none further than max: read within 250 m, then twice as far and twice
// again, till k are within the circle (then none outside it is nearer). Nearest first,
// each with d, its metres; dist(a, b), metres between two points.
export function nearest(pt, k, max, read, dist) {
  let r = Math.min(250, max), found, reads = 0;
  for (;;) {
    found = [];
    reads++;
    for (const row of read(r)) { const d = dist(pt, row.p); if (d <= r) found.push({ ...row, d }); }
    if (found.length >= k || r >= max) break;
    r = Math.min(r * 2, max);
  }
  return { rows: found.sort((a, b) => a.d - b.d).slice(0, k), reads };
}

// What read(box) finds, by cells of size degrees: each cell read once (get(cellBox), rows
// with p, [lon, lat], at least those whose point is in it), kept in cells (a Map) while
// it holds at most max rows; then the rows whose point is in box. A row is its point's
// cell's alone (one on an edge, the next cell's).
export function byCells(get, size, cells = new Map(), max = Infinity) {
  let kept = 0;
  return (box) => {
    const out = [];
    for (let cx = Math.floor(box[0] / size); cx <= Math.floor(box[2] / size); cx++)
      for (let cy = Math.floor(box[1] / size); cy <= Math.floor(box[3] / size); cy++) {
        const k = `${cx},${cy}`;
        let rows = cells.get(k);
        if (!rows) {
          rows = get([cx * size, cy * size, (cx + 1) * size, (cy + 1) * size]).filter((r) => Math.floor(r.p[0] / size) === cx && Math.floor(r.p[1] / size) === cy);
          if (kept + rows.length <= max) { cells.set(k, rows); kept += rows.length; }
        }
        for (const r of rows) if (r.p[0] >= box[0] && r.p[0] <= box[2] && r.p[1] >= box[1] && r.p[1] <= box[3]) out.push(r);
      }
    return out;
  };
}
