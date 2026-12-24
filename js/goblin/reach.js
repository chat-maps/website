// SPDX-License-Identifier: AGPL-3.0-only
// Whether a shape reaches a box (a region's cut, #592/#905: its coarse outline, the box
// widened by the outline's error): a point of it in the box, a line of it across the box,
// or the box inside one of its areas (not in a hole).

/** `box` widened by `metres` on every side. */
export function widened([w, s, e, n], metres) {
  const lat = metres / 111195, lon = metres / (111195 * Math.max(0.01, Math.cos((Math.max(Math.abs(s), Math.abs(n)) * Math.PI) / 180)));
  return [w - lon, s - lat, e + lon, n + lat];
}

const inBox = ([x, y], [w, s, e, n]) => x >= w && x <= e && y >= s && y <= n;

// Whether the segment a-b crosses the box (Liang-Barsky).
function crosses([x0, y0], [x1, y1], [w, s, e, n]) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - w], [dx, e - x0], [-dy, y0 - s], [dy, n - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}

// Whether `pt` is inside a polygon's rings (its outer ring, not its holes: by parity).
function insidePolygon([x, y], rings) {
  let inside = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const linesOf = (g) => g.type === "Point" ? [[g.coordinates]] : g.type === "MultiPoint" ? g.coordinates.map((p) => [p])
  : g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" || g.type === "Polygon" ? g.coordinates
  : g.type === "MultiPolygon" ? g.coordinates.flat() : g.type === "GeometryCollection" ? g.geometries.flatMap(linesOf) : [];
const polygonsOf = (g) => g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : g.type === "GeometryCollection" ? g.geometries.flatMap(polygonsOf) : [];

/** Whether geometry `g` reaches `box` ([w, s, e, n]). */
export function reaches(g, box) {
  if (!g) return true;
  for (const line of linesOf(g)) {
    if (line.some((p) => inBox(p, box))) return true;
    for (let i = 1; i < line.length; i++) if (crosses(line[i - 1], line[i], box)) return true;
  }
  // (No edge near it: the box all inside an area, or all outside.)
  const mid = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return polygonsOf(g).some((rings) => insidePolygon(mid, rings));
}
