// The streets near a place, from the basemap's Protomaps tiles (their
// `roads` layer, which has the names): to tell apart, in the
// pin suggestions, places that have no address (issue #129): "near King
// Street West & Weber Street East". The GOB lookup the suggestions come from
// leaves streets out (js/core/filters.js `named`), and the tiles are small
// and mostly in the browser's cache already, for the map.

import { decodeTile, geometryLines } from "./mvt.js";
import { readTiles, TILE_ZOOM } from "./tileways.js";
import { distanceTo } from "./distance.js";

// Streets, not paths, tracks, busways or railways: Protomaps' kinds, then the way's highway=*.
const STREETS = new Set(["highway", "major_road", "minor_road"]);
const NOT_STREETS = new Set(["track"]);
const NEAR_M = 150; // a street further than this isn't "near"
const MEET_M = 20; // two streets this close (at a point of one) meet there: a cross street

/** A tile's named streets as GeoJSON LineStrings in lng/lat, `name` their property. */
export function tileStreets(bytes, x, y, z = TILE_ZOOM) {
  const layer = decodeTile(bytes, ["roads"]).roads;
  if (!layer) return [];
  const size = layer.extent, k = 2 ** z;
  const lng = (px) => ((x + px / size) / k) * 360 - 180;
  const lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / k))) * 180) / Math.PI;
  const out = [];
  for (const f of layer.features) {
    const { name, kind, kind_detail: detail } = f.properties;
    if (f.type !== 2 || !name || !STREETS.has(kind) || NOT_STREETS.has(detail)) continue;
    for (const line of geometryLines(f.geometry)) out.push({ type: "Feature", properties: { name }, geometry: { type: "LineString", coordinates: line.map(([px, py]) => [lng(px), lat(py)]) } });
  }
  return out;
}

/**
 * "near A", or "near A & B" where B is a street that meets A close by: A the
 * nearest street to `point` ([lng, lat]) within NEAR_M, B the nearest other
 * one within NEAR_M that comes within MEET_M of A. "" with none near.
 */
export function nearStreets(point, streets) {
  const byName = new Map(); // name -> { m, lines }
  for (const f of streets) {
    const m = distanceTo(point, f.geometry);
    if (m > NEAR_M) continue;
    const s = byName.get(f.properties.name);
    if (s) (s.m = Math.min(s.m, m)), s.lines.push(f.geometry);
    else byName.set(f.properties.name, { m, lines: [f.geometry] });
  }
  const near = [...byName].sort((a, b) => a[1].m - b[1].m);
  if (!near.length) return "";
  const [first, { lines }] = near[0];
  // In metres round the point; the segments within 2 × NEAR_M of it.
  const k = 111320, kx = k * Math.cos((point[1] * Math.PI) / 180);
  const xy = ([lng, lat]) => [(lng - point[0]) * kx, (lat - point[1]) * k];
  const segs = (gs) => gs.flatMap((g) => { const ps = g.coordinates.map(xy); return ps.slice(1).map((b, i) => [ps[i], b]); })
    .filter(([a, b]) => segToPoint([0, 0], a, b) <= 2 * NEAR_M);
  const mine = segs(lines);
  const cross = near.slice(1).find(([, s]) => segs(s.lines).some(([a, b]) => mine.some(([c, d]) => segsMeet(a, b, c, d, MEET_M))));
  return cross ? `near ${first} & ${cross[0]}` : `near ${first}`;
}

// Metres from p to the segment a–b (all [x, y] in metres).
function segToPoint(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// Whether segments a–b and c–d cross, or come within `m` metres of each other.
function segsMeet(a, b, c, d, m) {
  const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  return Math.min(segToPoint(a, c, d), segToPoint(b, c, d), segToPoint(c, a, b), segToPoint(d, a, b)) <= m;
}

const cache = new Map(); // "x/y" -> the tile's streets (a few dozen tiles kept)

/** nearStreets for a point, from the tiles round it (readTiles). */
export async function streetsNear([lng, lat], opts = {}) {
  const dLat = (2 * NEAR_M) / 111320, dLng = dLat / Math.cos((lat * Math.PI) / 180);
  const streets = [];
  const box = [lng - dLng, lat - dLat, lng + dLng, lat + dLat];
  const fresh = [];
  await readTiles(box, (b, x, y) => fresh.push([`${x}/${y}`, tileStreets(b, x, y)]), { ...opts, skip: (x, y) => { const s = cache.get(`${x}/${y}`); if (s) streets.push(...s); return !!s; } });
  for (const [key, s] of fresh) {
    cache.set(key, s);
    streets.push(...s);
    if (cache.size > 48) cache.delete(cache.keys().next().value);
  }
  return nearStreets([lng, lat], streets);
}
