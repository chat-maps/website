// Feature labels: the OSM name of each feature. Pure functions, no DOM.
// Points are labelled where they are; polygons at one point well inside them
// (not once per map tile, as MapLibre would); lines along themselves on the
// map, and at their middle in an SVG.

export const labelText = (props) => (props && typeof props.name === "string" ? props.name.trim() : "");

// Squared distance from p to segment ab, with x scaled by k (shrinks degrees
// of longitude away from the equator).
function segDist2([px, py], [ax, ay], [bx, by], k) {
  let dx = (bx - ax) * k, dy = by - ay;
  let t = dx || dy ? (((px - ax) * k) * dx + (py - ay) * dy) / (dx * dx + dy * dy) : 0;
  t = Math.max(0, Math.min(1, t));
  dx = (px - ax) * k - t * dx;
  dy = py - ay - t * dy;
  return dx * dx + dy * dy;
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return Math.abs(a / 2);
}

/**
 * A point well inside a polygon (rings: outer then holes): of a grid of
 * candidates, the one farthest from any edge. Good enough for a label.
 */
export function polygonLabelPoint(rings, n = 16) {
  const outer = rings[0];
  const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
  const [w, e, s, nn] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos((((s + nn) / 2) * Math.PI) / 180);
  let best = null, bestD = -1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = [w + ((i + 0.5) / n) * (e - w), s + ((j + 0.5) / n) * (nn - s)];
      if (!inRing(p, outer) || rings.slice(1).some((h) => inRing(p, h))) continue;
      let d = Infinity;
      for (const r of rings) for (let a = 0; a < r.length - 1 && d > bestD; a++) d = Math.min(d, segDist2(p, r[a], r[a + 1], k));
      if (d > bestD) [best, bestD] = [p, d];
    }
  }
  return best || outer[0];
}

// The middle vertex of a feature's longest line part.
function lineMiddle(lines) {
  const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
  return longest[Math.floor(longest.length / 2)];
}

/**
 * One label point per named feature: { coordinates, name, kind } where kind
 * is "point", "area" or "line". Lines also keep their geometry in `line`,
 * for labels drawn along them.
 */
export function labelPoints(fc) {
  const out = [];
  for (const f of fc?.features || []) {
    const name = labelText(f.properties);
    const g = f.geometry;
    if (!name || !g) continue;
    if (g.type === "Point") out.push({ name, kind: "point", coordinates: g.coordinates });
    else if (g.type === "MultiPoint") for (const c of g.coordinates) out.push({ name, kind: "point", coordinates: c });
    else if (g.type === "Polygon" || g.type === "MultiPolygon") {
      const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      const biggest = polys.reduce((a, b) => (ringArea(b[0]) > ringArea(a[0]) ? b : a));
      out.push({ name, kind: "area", coordinates: polygonLabelPoint(biggest) });
    } else if (g.type === "LineString" || g.type === "MultiLineString") {
      const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
      out.push({ name, kind: "line", coordinates: lineMiddle(lines), line: g });
    }
  }
  return out;
}

/** Labels as GeoJSON for MapLibre: points for points and areas, lines for lines. */
export function labelGeoJSON(fc) {
  return {
    type: "FeatureCollection",
    features: labelPoints(fc).map((l) => ({
      type: "Feature",
      properties: { name: l.name, kind: l.kind },
      geometry: l.kind === "line" ? l.line : { type: "Point", coordinates: l.coordinates },
    })),
  };
}

/** A layer's colour darkened for text, so light colours stay readable. */
export function labelColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#333333";
  const n = parseInt(m[1], 16);
  return "#" + [16, 8, 0].map((s) => Math.round(((n >> s) & 255) * 0.55).toString(16).padStart(2, "0")).join("");
}
