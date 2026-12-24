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
// Each dot's area's properties (not sent to the map), for withAreaColours.
const AREA = Symbol("area");

/**
 * The dots with their areas' colours as they are now (_c: a field's class,
 * applyStyleFields): the dots may have been worked out before the layer was
 * coloured (its legend's swatch), and are kept per zoom.
 */
export function withAreaColours(fc) {
  let changed = false;
  const features = fc.features.map((m) => {
    const c = m[AREA]?._c;
    if (!m[AREA] || c === m.properties._c) return m;
    changed = true;
    const { _c, ...rest } = m.properties;
    return { ...m, properties: c ? { ...rest, _c: c } : rest };
  });
  return changed ? { ...fc, features } : fc;
}

// A dot, standing for the area with properties `p`.
const dotFor = (p, at, more) => ({
  [AREA]: p,
  type: "Feature",
  // (Its colour as the area's: its OSM colour, or its class's when coloured by a field: _c.)
  properties: { ...(p["@type"] ? { _ref: `${p["@type"]}/${p["@id"]}` } : {}), ...(ownColor(p) ? { _colour: ownColor(p) } : {}), ...(p._c ? { _c: p._c } : {}), ...(p._from ? { _from: p._from } : {}), ...more },
  geometry: { type: "Point", coordinates: at },
});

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
    out.push(dotFor(f.properties || {}, [(w + e) / 2, (s + n) / 2]));
  }
  return { type: "FeatureCollection", features: out };
}

const mercator = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
// (Kept: a layer's drawn as it's first read, again once whole, and as it's styled.)
const dots = new WeakMap();
/** Where a shape's dot goes ({ at: [lng, lat], x, y }) and how big the shape is (size): x, y
 *  and size from 0 to 1 across the world. Null for a line. */
export function dotOf(g) {
  if (!dots.has(g)) dots.set(g, placeOf(g));
  return dots.get(g);
}
function placeOf(g) {
  if (g.type === "Point") return { at: g.coordinates, x: (g.coordinates[0] + 180) / 360, y: mercator(g.coordinates[1]), size: 0 };
  if (g.type !== "Polygon" && g.type !== "MultiPolygon") return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((q) => q[0])) for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const at = [(w + e) / 2, (s + n) / 2];
  return { at, x: (at[0] + 180) / 360, y: mercator(at[1]), size: Math.max((e - w) / 360, mercator(s) - mercator(n)) };
}

// (An area of no size at all: a dot however far in.)
const ALWAYS = 30;
/**
 * The map's dots for a layer's areas, for every zoom at once: each with the zoom it's an
 * area from (_to), which the map's own filter reads (DOTTED). Worked out and sent once, not
 * at each move, which held the page up as a zoom ended. Otherwise as smallAreaMarkers.
 */
export function areaMarkers(fc, maxPx) {
  const out = [];
  if (!fc || backdropAreas(fc)) return { type: "FeatureCollection", features: out };
  for (const f of fc.features) {
    if (!f.geometry || f.geometry.type === "Point" || f.properties?._outside) continue;
    const d = dotOf(f.geometry);
    if (d) out.push(dotFor(f.properties || {}, d.at, { _to: d.size ? Math.min(ALWAYS, Math.round(Math.log2(maxPx / (d.size * 512)))) : ALWAYS }));
  }
  return { type: "FeatureCollection", features: out };
}
/** The map's filter for the areas that are dots at its zoom. */
export const DOTTED = ["<", ["zoom"], ["get", "_to"]];
/** How many of areaMarkers' are, at a zoom. */
export const dottedAt = (markers, zoom) => markers.features.reduce((n, m) => n + (Math.floor(zoom) < m.properties._to), 0);
