// The paths and streets people can walk on, from the basemap's Protomaps
// vector tiles (their `roads` layer) rather than the GOB: the tiles are
// small, already shared with the map, and rebuilt nightly, so a published map
// can be routed without the GOB (issues #117, #180). For js/core/routing.js:
// lines as GeoJSON in lng/lat, each cut at its tile's edge, with `_level`
// saying which lines may be joined where the tiles lost a junction's shared
// point (buildGraph `join`).

import { decodeTile, geometryLines } from "./mvt.js";
import { BASEMAP_TILEJSON } from "./basemap.js";

/** How js/core/routing.js buildGraph joins these lines (the comparison with the GOB's ways: tools/walk-compare.mjs). */
// (3 m: the tiles simplify lines and drop junctions' shared points more than
// OpenFreeMap's did; 1 m left many side streets unjoined.)
export const TILE_GRAPH = { join: 3, crossings: true };

export const TILE_ZOOM = 15; // the tiles' deepest zoom, where every path is

// What js/core/routing.js WALK_RULES takes, in Protomaps' words: `kind_detail`
// is the way's highway=* (sidewalk and crossing: footway=*; platform: a
// transit platform), `kind` its group (rail, ferry and the like aren't
// walked). The tiles keep `access` but not `foot`.
const WALK_DETAILS = new Set([
  "primary", "primary_link", "secondary", "secondary_link", "tertiary", "tertiary_link",
  "residential", "unclassified", "living_street", "road", "service", "track",
  "footway", "sidewalk", "crossing", "path", "pedestrian", "steps", "cycleway", "bridleway", "platform",
]);
const NOT_WALKED = new Set(["rail", "ferry", "aerialway", "aeroway"]);

/** Whether people can walk along a roads feature (its properties). */
export function walkable(p) {
  if (!p || NOT_WALKED.has(p.kind) || !WALK_DETAILS.has(p.kind_detail)) return false;
  return p.access !== "no" && p.access !== "private";
}

/** The tiles over a box [w, s, e, n] at zoom z: [x, y] each. */
export function tilesOver([w, s, e, n], z = TILE_ZOOM) {
  const k = 2 ** z;
  const tx = (lng) => Math.min(k - 1, Math.max(0, Math.floor(((lng + 180) / 360) * k)));
  const ty = (lat) => Math.min(k - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * k)));
  const out = [];
  for (let x = tx(w); x <= tx(e); x++) for (let y = ty(n); y <= ty(s); y++) out.push([x, y]);
  return out;
}

// A line cut to the square [0, size] (the tile without its buffer): the pieces inside.
export function clipToTile(line, size) {
  const inside = ([x, y]) => x >= 0 && x <= size && y >= 0 && y <= size;
  const pieces = [];
  let cur = null;
  for (let i = 1; i < line.length; i++) {
    const seg = clipSegment(line[i - 1], line[i], size);
    if (!seg) { cur = null; continue; }
    const [a, b] = seg;
    if (!cur || cur.at(-1)[0] !== a[0] || cur.at(-1)[1] !== a[1]) pieces.push((cur = [a]));
    cur.push(b);
    if (!inside(line[i])) cur = null;
  }
  return pieces.filter((p) => p.length > 1);
}

// Liang–Barsky: the part of segment a→b inside the square, or null.
function clipSegment([x0, y0], [x1, y1], size) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0], [dx, size - x0], [-dy, y0], [dy, size - y0]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [[x0 + t0 * dx, y0 + t0 * dy], [x0 + t1 * dx, y0 + t1 * dy]];
}

/**
 * A tile's walkable lines as GeoJSON features in lng/lat, cut at the tile's
 * edge (the next tile has the rest). `_level`: bridges and tunnels apart from
 * the ground, so a path is never joined to the road under it. (The tiles have
 * no layer=*, so a subway platform mapped under a street with no tunnel is on
 * the ground's level.)
 */
export function tileWalkways(bytes, x, y, z = TILE_ZOOM) {
  // (Not the tiles' pedestrian squares, in `landuse`: their edges share no
  // points with the paths that meet them, so a walk that starts on one is
  // stranded: tools/walk-compare.mjs, Waterloo.)
  const { roads } = decodeTile(bytes, ["roads"]);
  const out = [];
  const add = (layer, f, kind_detail, level) => {
    const size = layer.extent, k = 2 ** z;
    const lng = (px) => ((x + px / size) / k) * 360 - 180;
    const lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / k))) * 180) / Math.PI;
    for (const piece of geometryLines(f.geometry).flatMap((l) => clipToTile(l, size))) {
      out.push({ type: "Feature", properties: { kind_detail, _level: level }, geometry: { type: "LineString", coordinates: piece.map(([px, py]) => [lng(px), lat(py)]) } });
    }
  };
  for (const f of roads?.features || []) {
    if (f.type !== 2 || !walkable(f.properties)) continue;
    const p = f.properties;
    add(roads, f, p.kind_detail, p.is_bridge ? "bridge" : p.is_tunnel ? "tunnel" : "");
  }
  return out;
}

let tilejson = null;
const template = (fetchFn) => (tilejson ??= fetchFn(BASEMAP_TILEJSON).then((r) => {
  if (!r.ok) throw new Error(`Protomaps: TileJSON HTTP ${r.status}`);
  return r.json();
}).then((j) => j.tiles[0]).catch((err) => { tilejson = null; throw err; }));

/**
 * Read the basemap's tiles over a box [w, s, e, n] at zoom `zoom` (the
 * browser's HTTP cache has those the map has shown), a few at a time as the
 * map does: `each(bytes, x, y)` for each, but those `skip(x, y)` says are
 * already had. `tiles`: a tile URL template ({z}/{x}/{y}) to read instead.
 * @returns {Promise<{tiles: number, bytes: number}>}
 */
export async function readTiles(bbox, each, { signal, fetch: fetchFn = globalThis.fetch, tiles = null, skip = null, zoom = TILE_ZOOM } = {}) {
  const list = tilesOver(bbox, zoom).filter(([x, y]) => !skip?.(x, y));
  if (!list.length) return { tiles: 0, bytes: 0 };
  const url = tiles || (await template(fetchFn));
  let bytes = 0;
  let next = 0;
  const work = async () => {
    while (next < list.length) {
      const [x, y] = list[next++];
      signal?.throwIfAborted();
      const r = await fetchFn(url.replace("{z}", zoom).replace("{x}", x).replace("{y}", y), { signal });
      if (r.status === 204 || r.status === 404) continue; // nothing there (open sea)
      if (!r.ok) throw new Error(`Protomaps: tile ${zoom}/${x}/${y} HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      bytes += b.length;
      each(b, x, y);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, work));
  return { tiles: list.length, bytes };
}

/**
 * The walkable lines in a box [w, s, e, n], from the basemap's tiles
 * (readTiles).
 * @returns {Promise<{features: object[], tiles: number, bytes: number}>}
 */
export async function tileWalkwaysIn(bbox, opts = {}) {
  const features = [];
  const read = await readTiles(bbox, (b, x, y) => features.push(...tileWalkways(b, x, y, opts.zoom)), opts);
  return { features, ...read };
}
