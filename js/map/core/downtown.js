// A city's downtown (issue #88), from the boundary file alone: no list of
// downtowns. OSM puts a city's label point (its relation's label or admin
// centre node, label_lon/label_lat since #85) at its centre, usually by
// city hall. Where the city has parts (a set with summaries), downtown is
// those nearest that point, about 5 km² of them for a city of 1.3 million,
// more for a bigger one (parts.js downtownOrder); where it hasn't (Seattle
// today), a circle round the point, within the city. A city that names a
// part as its downtown ("Downtown" in Pittsburgh, "City Centre" in
// Windsor) gets that part. Either way the user
// can make it bigger or smaller.
//
// A circle is kept with a map as a recipe ({ of, lon, lat, km }), drawn
// again from the city's outline as it is then (as the rest of a big place
// is, js/map/core/parts.js), so a map follows OSM.

import polygonClipping from "../../lib/polygon-clipping.js";
import { centreOf, boxOf, downtownPlan, reader, polys, round5 } from "./parts.js";

export const CIRCLE_KM = 1.5;
export const MIN_KM = 0.5;
export const MAX_KM = 10;

/** A circle's ring, [lon, lat] points, `km` round the point. */
export function circleRing(lon, lat, km, n = 64) {
  const ring = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * (i % n)) / n;
    ring.push([lon + (km * Math.sin(a)) / (111.32 * Math.cos((lat * Math.PI) / 180)), lat + (km * Math.cos(a)) / 110.57]);
  }
  return ring;
}

// The circle, within the place's outline (all of it if that can't be cut).
function clipped(geometry, { lon, lat, km }) {
  const circle = [[circleRing(lon, lat, km)]];
  let out;
  try { out = /Polygon/.test(geometry?.type || "") ? polygonClipping.intersection(circle, polys(geometry)) : circle; } catch { out = circle; }
  if (!out.length) out = circle;
  return round5(out.length === 1 ? { type: "Polygon", coordinates: out[0] } : { type: "MultiPolygon", coordinates: out });
}

/** A downtown circle as a part: an id, a name, its outline and how to draw it again (`circle`). */
export function circlePart(place, circle) {
  const geometry = clipped(place.geometry, circle);
  return { osm: `${place.osm}:downtown`, name: `Downtown ${place.name}`, geometry, bbox: boxOf(geometry), ...centreOf(geometry), circle: { of: place.osm, lon: circle.lon, lat: circle.lat, km: circle.km } };
}

/** A circle's outline, drawn again from the boundary file as it is now; null if the place can't be read. */
export async function circleOutline(circle, opts = {}) {
  const f = await reader(opts)(circle.of).catch(() => null);
  if (!f) return null;
  return clipped(f.geometry, circle);
}

/** A bigger or smaller circle: a quarter more or less, within bounds. */
export const resized = (km, bigger) => Math.min(MAX_KM, Math.max(MIN_KM, Math.round((bigger ? km * 1.25 : km / 1.25) * 100) / 100));

/**
 * A place's downtown, or null if it isn't in the boundary file.
 * @returns {Promise<null | { place: { osm, name, geometry }, middle: number[], kind: string,
 *   parts?: { osm, name, centre, size }[], n?: number, circle?: { lon, lat, km } }>}
 *   `parts`: all the finest set's parts, nearest the middle first (oversized ones last), the first `n` the
 *   downtown (`kind`: what they are, "community"); else `circle`.
 */
export async function downtownOf(osm, opts = {}) {
  const f = await reader(opts)(osm);
  if (!f) return null;
  const pr = f.properties || {};
  const place = { osm, name: pr.name_en || pr.name, geometry: f.geometry };
  const middle = Number.isFinite(pr.label_lon) && Number.isFinite(pr.label_lat) ? [pr.label_lon, pr.label_lat] : centreOf(f.geometry).centre;
  if (!middle) return null;
  // Its own (a part named "Downtown"), or the parts nearest its middle (parts.js downtownPlan).
  const plan = downtownPlan(pr, place.name);
  if (plan) return { place, middle, kind: plan.kind, parts: plan.parts, n: plan.n, named: plan.named };
  return { place, middle, kind: "circle", circle: { lon: middle[0], lat: middle[1], km: CIRCLE_KM } };
}
