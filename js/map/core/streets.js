// The streets near a place, from the basemap's OpenFreeMap tiles (the
// OpenMapTiles schema's `transportation_name` layer): to tell apart, in the
// pin suggestions, places that have no address (issue #129): "near King
// Street West & Weber Street East". The GOB lookup the suggestions come from
// leaves streets out (js/map/core/filters.js `named`), and the tiles are small
// and mostly in the browser's cache already, for the map.

import { decodeTile, geometryLines } from "./mvt.js";
import { readTiles, tilesOver, OFM_ZOOM } from "./ofmways.js";
import { distanceTo } from "./distance.js";

// Streets, not paths, busways or railways.
const STREETS = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]);
const NEAR_M = 150; // a street further than this isn't "near"
const MEET_M = 20; // two streets this close (at a point of one) meet there: a cross street

/** A tile's named streets as GeoJSON LineStrings in lng/lat, `name` their property. */
export function tileStreets(bytes, x, y, z = OFM_ZOOM) {
  const layer = decodeTile(bytes, ["transportation_name"]).transportation_name;
  if (!layer) return [];
  const size = layer.extent, k = 2 ** z;
  const lng = (px) => ((x + px / size) / k) * 360 - 180;
  const lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / k))) * 180) / Math.PI;
  const out = [];
  for (const f of layer.features) {
    const { name, class: cls } = f.properties;
    if (f.type !== 2 || !name || !STREETS.has(cls)) continue;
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
  // A stretch named after an address ("7 Upper Mercer Street") goes by its street's name, where that's near too.
  const plain = near.find(([name]) => name !== near[0][0] && near[0][0].toLowerCase().includes(name.toLowerCase()));
  const [first, { lines }] = plain || near[0];
  // In metres round the point; the segments within 2 × NEAR_M of it.
  const k = 111320, kx = k * Math.cos((point[1] * Math.PI) / 180);
  const xy = ([lng, lat]) => [(lng - point[0]) * kx, (lat - point[1]) * k];
  const segs = (gs) => gs.flatMap((g) => { const ps = g.coordinates.map(xy); return ps.slice(1).map((b, i) => [ps[i], b]); })
    .filter(([a, b]) => segToPoint([0, 0], a, b) <= 2 * NEAR_M);
  const mine = segs(lines);
  // (Not one whose name is the first's, or holds it: "7 Upper Mercer Street", a stretch of Upper Mercer Street.)
  const same = (a, b) => a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase());
  const cross = near.slice(1).find(([name, s]) => !same(name, first) && segs(s.lines).some(([a, b]) => mine.some(([c, d]) => segsMeet(a, b, c, d, MEET_M))));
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

/** The box round a point that nearStreets looks in: NEAR_M, twice over (a cross street's segments). */
function nearBox([lng, lat]) {
  const dLat = (2 * NEAR_M) / 111320, dLng = dLat / Math.cos((lat * Math.PI) / 180);
  return [lng - dLng, lat - dLat, lng + dLng, lat + dLat];
}

/**
 * nearStreets for many points (an unnamed layer's things, js/map/plugins/within):
 * Map of each point's index -> "near A & B", for those with a street near.
 * Reads only the tiles round the points, each once; none when that's more
 * than `maxTiles` (a whole country's parking), so the caller does without.
 */
export async function streetsNearAll(points, { maxTiles = 250, ...opts } = {}) {
  const need = new Set();
  const tilesOf = points.map((p) => tilesOver(nearBox(p)).map(([x, y]) => `${x}/${y}`));
  for (const ts of tilesOf) for (const t of ts) need.add(t);
  const out = new Map();
  if (!need.size || need.size > maxTiles) return out;
  const streets = new Map();
  for (const t of need) if (cache.has(t)) streets.set(t, cache.get(t));
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) { const b = nearBox(p); w = Math.min(w, b[0]); s = Math.min(s, b[1]); e = Math.max(e, b[2]); n = Math.max(n, b[3]); }
  await readTiles([w, s, e, n], (b, x, y) => streets.set(`${x}/${y}`, tileStreets(b, x, y)), { ...opts, skip: (x, y) => !need.has(`${x}/${y}`) || streets.has(`${x}/${y}`) });
  points.forEach((p, i) => {
    const near = nearStreets(p, tilesOf[i].flatMap((t) => streets.get(t) || []));
    if (near) out.set(i, near);
  });
  return out;
}
