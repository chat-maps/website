// Ski areas: what to offer when the area's outline cuts ski runs or lifts,
// and the places of a layer of ski areas. Most are drawn as
// landuse=winter_sports ("Espace Liberté", "Les Portes du Soleil"). Others
// are only a site=piste relation of their runs and lifts (Chicopee, Nakiska),
// or a ski hill's grounds (landuse=recreation_ground or leisure=sports_centre
// with sport=skiing). As the place index has them (data-places
// tools/build-places-osm.mjs), issue #211.

import polygonClipping from "../../lib/polygon-clipping.js";
import { geometryArea } from "../../shared/measure.js";

const RULES = [
  { landuse: "winter_sports" },
  { site: "piste" },
  { sport: "~skiing", landuse: "recreation_ground" },
  { sport: "~skiing", leisure: "sports_centre" },
];

const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const isSite = (f) => f.properties["@type"] === "relation" && f.properties.site === "piste";
const drawn = (f) => f.properties.landuse === "winter_sports";

// A site=piste relation's members' points: its runs' and lifts' (and any nodes').
function pointsOf(g) {
  if (!g) return [];
  if (g.type === "Point") return [g.coordinates];
  if (g.type === "LineString" || g.type === "MultiPoint") return g.coordinates;
  if (g.type === "MultiLineString" || g.type === "Polygon") return g.coordinates.flat();
  if (g.type === "MultiPolygon") return g.coordinates.flat(2);
  if (g.type === "GeometryCollection") return g.geometries.flatMap(pointsOf);
  return [];
}

// How far round its runs and lifts a site=piste's outline reaches, in degrees
// (about 50 m), as the place index draws it (ST_Buffer of the hull, 0.0005).
const MARGIN = 0.0005;

/**
 * The outline round a site=piste relation's runs and lifts: their convex
 * hull, MARGIN wider. Null with fewer than 3 points.
 */
export function hullOf(points) {
  const seen = new Set();
  const pts = [];
  for (const [x, y] of points) {
    const k = `${x},${y}`;
    if (!seen.has(k)) { seen.add(k); pts.push([x, y]); }
  }
  if (pts.length < 3) return null;
  // Each point as a ring of 16 round it: the hull of them all is the hull, buffered.
  const ring = [];
  for (const [x, y] of pts) for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    ring.push([x + MARGIN * Math.cos(a), y + MARGIN * Math.sin(a)]);
  }
  ring.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  const hull = [...half(ring), ...half([...ring].reverse())];
  return { type: "Polygon", coordinates: [[...hull, hull[0]]] };
}

const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
function overlap(a, b) {
  try {
    const out = polygonClipping.intersection(polys(a), polys(b));
    return out.length ? geometryArea({ type: "MultiPolygon", coordinates: out }) : 0;
  } catch {
    return 0;
  }
}

/**
 * Ski areas as areas, one each. A site=piste relation (from the tiles, the
 * lines of its runs and lifts) gets its outline from the place index's
 * boundary file (`outlineOf("r123")`: a (Multi)Polygon or null); else the
 * hull round its runs and lifts. Then, as the place index does: a ski area
 * that isn't landuse=winter_sports only where none is (not mostly in one,
 * nor round most of one), and a site=piste's outline (a guess) only where no
 * ski area is drawn. Other features are kept as they are.
 */
export async function skiAreaShapes(features, outlineOf) {
  const out = await Promise.all(features.map(async (f) => {
    // A ski hill's grounds are an area, and not a building: a point
    // (Nakiska's, as well as its runs' site=piste) or a ski club's lodge isn't the hill.
    if (!drawn(f) && !isSite(f) && (f.properties.building !== undefined || f.properties["@type"] === "node")) return null;
    if (!isSite(f)) return f;
    const g = await outlineOf(`r${f.properties["@id"]}`).catch(() => null);
    if (isArea(g)) {
      const { "@incomplete": _, ...properties } = f.properties;
      return { ...f, geometry: g, properties };
    }
    const hull = hullOf(pointsOf(f.geometry));
    return hull ? { ...f, geometry: hull } : null;
  }));
  const areas = out.filter((f) => f && isArea(f.geometry));
  const size = new Map(areas.map((f) => [f, geometryArea(f.geometry)]));
  const beaten = (d) => areas.some((w) => {
    if (w === d || !(drawn(w) || (isSite(d) && !isSite(w)))) return false;
    const o = overlap(w.geometry, d.geometry);
    return o > 0.3 * size.get(d) || o > 0.5 * size.get(w);
  });
  return out.filter((f) => f && !(isArea(f.geometry) && !drawn(f) && beaten(f)));
}

export const SKI_AREAS = { kind: "winter_sports", label: "ski area", rules: RULES, shapes: skiAreaShapes };
