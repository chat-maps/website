// Areas too small to see at the map's zoom (a restaurant's building, at city
// scale) are also drawn as a dot, like the features mapped as points, so
// they all look alike. Zoomed in, the shape shows instead.

import { ownColor, backdropAreas } from "./labels.js";

/** Whether a layer's small areas get dots: not shaded areas (a choropleth's areas tile the map,
 * each in its figure's colour), nor areas with neither fill nor border (just their labels). */
export const marksSmallAreas = (style) => !style?.shade && !(style?.fill === false && style?.outline === false);

/** The size, in px, below which an area gets a dot: the dot's own size, at least 20. */
export const markerSize = (width) => Math.max(20, 2 * (width + 1.5));

/**
 * A dot (Point) for each area of `fc` smaller than `maxPx` on screen, at the
 * middle of its box. Each points to its feature (_ref, "way/123").
 * @param {GeoJSON.FeatureCollection} fc
 * @param {(lngLat: [number, number]) => [number, number]} project  to screen px
 */
export function smallAreaMarkers(fc, project, maxPx) {
  const out = [];
  if (backdropAreas(fc)) return { type: "FeatureCollection", features: out }; // (no dots for a backdrop)
  for (const f of fc?.features || []) {
    const g = f.geometry;
    if (!g || f.properties?._outside || (g.type !== "Polygon" && g.type !== "MultiPolygon")) continue;
    const rings = g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]);
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const r of rings) for (const [x, y] of r) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    const [x0, y0] = project([w, n]);
    const [x1, y1] = project([e, s]);
    if (Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) >= maxPx) continue;
    const p = f.properties || {};
    out.push({
      type: "Feature",
      // (Its colour as the area's: its OSM colour, or its class's when coloured by a field: _c.)
      properties: { ...(p["@type"] ? { _ref: `${p["@type"]}/${p["@id"]}` } : {}), ...(ownColor(p) ? { _colour: ownColor(p) } : {}), ...(p._c ? { _c: p._c } : {}) },
      geometry: { type: "Point", coordinates: [(w + e) / 2, (s + n) / 2] },
    });
  }
  return { type: "FeatureCollection", features: out };
}
