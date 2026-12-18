// SPDX-License-Identifier: AGPL-3.0-only
// How far a point is from an area's edge, in metres (near enough: degrees scaled at the
// point's latitude), for a simplified outline: within its error of the edge, the area's
// own outline is wanted to say whether it's in (#383; tools/goblin/simplify.mjs).
const M = 111320; // metres a degree of latitude (and of longitude at the equator)

/** Metres from p to the segment a-b, longitude scaled by k (cos of the latitude). */
export function segmentMetres(p, a, b, k) {
  const ax = (a[0] - p[0]) * k, ay = a[1] - p[1], bx = (b[0] - p[0]) * k, by = b[1] - p[1];
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const s = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
  const x = ax + s * dx, y = ay + s * dy;
  return Math.sqrt(x * x + y * y) * M;
}

/** A polygon's or multipolygon's rings. */
export const ringsOf = (g) => (g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : []);

/** Metres from p to the nearest edge of g (a Polygon or MultiPolygon). */
export function edgeMetres(p, g) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  let best = Infinity;
  for (const r of ringsOf(g)) for (let i = 1; i < r.length; i++) best = Math.min(best, segmentMetres(p, r[i - 1], r[i], k));
  return best;
}
