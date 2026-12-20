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
  const mark = (x, y) => { const i = Math.min(k - 1, Math.max(0, Math.floor((x - w) / dx))), j = Math.min(k - 1, Math.max(0, Math.floor((y - s) / dy))); on[j * k + i] = 1; };
  const { polys } = partsOf(g);
  for (const rings of polys) for (const r of rings) for (let a = 1; a < r.length; a++) {
    const [x0, y0] = r[a - 1], [x1, y1] = r[a], steps = Math.ceil(Math.max(Math.abs(x1 - x0) / dx, Math.abs(y1 - y0) / dy) * 2) || 1;
    for (let t = 0; t <= steps; t++) mark(x0 + ((x1 - x0) * t) / steps, y0 + ((y1 - y0) * t) / steps);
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

// hexbin(geom, metres) (#632): the hexagon, about `metres` across, that a point is in, as
// GeoJSON: the same text for every point in it, to group by and draw. Pointy-topped, on a
// flat grid of true metres for the point's whole degree of latitude (so cells are even in
// size; a city across a whole degree, say 43° to 44°, has a seam there).
const M_LAT = 110574, M_LON = 111320;
export function hexbin([lon, lat], metres) {
  if (!(metres > 0) || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const k = Math.cos(Math.round(lat) * Math.PI / 180) * M_LON, s = metres / Math.sqrt(3);
  const x = lon * k, y = lat * M_LAT;
  // (Axial coordinates, rounded as cube coordinates: the nearest centre.)
  const fq = (Math.sqrt(3) / 3 * x - y / 3) / s, fr = (2 / 3 * y) / s, fs = -fq - fr;
  let q = Math.round(fq), r = Math.round(fr);
  const rs = Math.round(fs), dq = Math.abs(q - fq), dr = Math.abs(r - fr), ds = Math.abs(rs - fs);
  if (dq > dr && dq > ds) q = -r - rs; else if (dr > ds) r = -q - rs;
  const cx = s * Math.sqrt(3) * (q + r / 2), cy = s * 1.5 * r;
  const ring = [0, 1, 2, 3, 4, 5, 0].map((i) => {
    const a = (Math.PI / 180) * (60 * i - 30);
    return [+((cx + s * Math.cos(a)) / k).toFixed(6), +((cy + s * Math.sin(a)) / M_LAT).toFixed(6)];
  });
  return { type: "Polygon", coordinates: [ring] };
}
