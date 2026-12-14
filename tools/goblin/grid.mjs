// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's coordinates on a ~2 m grid (2 units of js/goblin/codec.js's
// 1e-5°: ~2.2 m north to south, ~1.6 m east to west at 43°N), which codec version 4
// keeps in half the bits. A point moves by at most ~1.1 m. A line that the grid would
// collapse (a shed, a crossing a metre long), or a ring it would leave with under half
// its area, keeps its ~1 m coordinates; so do boxes, which aren't drawn.
//   onGrid(records, stats?) -> records

const Q = 1e5;
const snap = (v) => (2 * Math.round(Math.round(v * Q) / 2)) / Q;
const pt = (c) => [snap(c[0]), snap(c[1])];
const area = (l) => { let a = 0; for (let i = 1; i < l.length; i++) a += l[i - 1][0] * l[i][1] - l[i][0] * l[i - 1][1]; return Math.abs(a / 2); };

function line(l, ring, stats) {
  const o = [];
  for (const c of l) { const p = pt(c); if (!o.length || o.at(-1)[0] !== p[0] || o.at(-1)[1] !== p[1]) o.push(p); }
  if (ring ? o.length < 4 || area(o) < area(l) / 2 : o.length < 2) { if (stats) stats.fine++; return l; }
  if (stats) stats.coarse++;
  return o;
}

function geom(g, stats) {
  switch (g.type) {
    case "Point": return { ...g, coordinates: pt(g.coordinates) };
    case "MultiPoint": return { ...g, coordinates: g.coordinates.map(pt) };
    case "LineString": return { ...g, coordinates: line(g.coordinates, false, stats) };
    case "MultiLineString": return { ...g, coordinates: g.coordinates.map((l) => line(l, false, stats)) };
    case "Polygon": return { ...g, coordinates: g.coordinates.map((l) => line(l, true, stats)) };
    case "MultiPolygon": return { ...g, coordinates: g.coordinates.map((p) => p.map((l) => line(l, true, stats))) };
    case "GeometryCollection": return { ...g, geometries: g.geometries.map((x) => geom(x, stats)) };
  }
  return g;
}

// stats: { coarse, fine } lines, added to.
export function onGrid(records, stats) {
  return records.map((r) => {
    const out = { ...r };
    if (r.p) out.p = pt(r.p);
    if (r.g) out.g = geom(r.g, stats);
    if (r.o) out.o = geom(r.o, stats);
    return out;
  });
}
