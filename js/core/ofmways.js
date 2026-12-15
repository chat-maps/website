// The paths and streets people can walk on, from the basemap's OpenFreeMap
// vector tiles (OpenMapTiles schema, `transportation` layer) rather than the
// GOB: the tiles are small, already shared with the map, and kept by
// OpenFreeMap build by build, so a published map can be routed without the
// GOB (issue #117). For js/core/routing.js: lines as GeoJSON in lng/lat,
// each cut at its tile's edge, with `_level` saying which lines may be
// joined where the tiles lost a junction's shared point (buildGraph `join`).

import { decodeTile, geometryLines } from "./mvt.js";

/** How js/core/routing.js buildGraph joins these lines (the comparison with the GOB's ways: tools/walk-compare.mjs). */
export const OFM_GRAPH = { join: 1, crossings: true };

/** The basemap's tiles (the TileJSON its style names); its `tiles` template has the build in it. */
export const OFM_TILEJSON = "https://tiles.openfreemap.org/planet";
export const OFM_ZOOM = 14; // the tiles' deepest zoom, where every path is

// What js/core/routing.js WALK_RULES takes, in the OpenMapTiles schema's
// words: `class` (minor: residential, unclassified, living_street, road;
// path: footway, path, cycleway, steps, bridleway, pedestrian…), with
// `subclass` saying which path; `foot` and `access` (OpenMapTiles' access is
// "no" for access=no or private).
const WALK_CLASSES = new Set(["primary", "secondary", "tertiary", "minor", "service", "track", "path"]);
// platform: a footway that is a transit platform is a path of subclass platform.
const PATHS = new Set(["footway", "path", "pedestrian", "steps", "cycleway", "bridleway", "platform"]);
const FOOT_YES = new Set(["yes", "designated", "permissive"]);

/** Whether people can walk along a transportation feature (its properties). */
export function walkable(p) {
  if (!p) return false;
  if (FOOT_YES.has(p.foot)) return true; // any road where walking is allowed by name (a trunk road's foot=yes)
  if (p.foot === "no" || p.foot === "private" || p.access === "no" || p.access === "private") return false;
  if (!WALK_CLASSES.has(p.class)) return false;
  return p.class !== "path" || !p.subclass || PATHS.has(p.subclass);
}

/** The z14 tiles over a box [w, s, e, n]: [x, y] each. */
export function tilesOver([w, s, e, n], z = OFM_ZOOM) {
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
 * edge (the next tile has the rest). `_level`: bridges, tunnels and
 * platforms, with their layer, apart from the ground, so a path is never
 * joined to the road under it.
 */
export function tileWalkways(bytes, x, y, z = OFM_ZOOM) {
  const layer = decodeTile(bytes, ["transportation"]).transportation;
  if (!layer) return [];
  const size = layer.extent, k = 2 ** z;
  const lng = (px) => ((x + px / size) / k) * 360 - 180;
  const lat = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / k))) * 180) / Math.PI;
  const out = [];
  for (const f of layer.features) {
    if (f.type !== 2 || !walkable(f.properties)) continue;
    const p = f.properties;
    // Only bridges, tunnels and platforms are apart: OSM joins a plain
    // layer=-1 or layer=1 way (steps down to a station, a ramp) to the ground
    // where they share a point, and the tiles can't say where that was. A
    // platform's layer is kept: a subway's is mapped under the street it
    // crosses with no tunnel (location=underground, which the tiles drop).
    const apart = p.brunnel === "bridge" || p.brunnel === "tunnel" || p.subclass === "platform";
    const level = apart ? `${p.brunnel || ""}${p.layer ?? ""}` : "";
    for (const piece of geometryLines(f.geometry).flatMap((l) => clipToTile(l, size))) {
      out.push({ type: "Feature", properties: { class: p.class, ...(p.subclass ? { subclass: p.subclass } : {}), _level: level }, geometry: { type: "LineString", coordinates: piece.map(([px, py]) => [lng(px), lat(py)]) } });
    }
  }
  return out;
}

/**
 * A tile's shapes of the features with these IDs (js/main.js addTileShapes draws
 * them), in lng/lat, as they are in the tile (into its buffer: draw them clipped to
 * it). `ids(layer)`: the IDs wanted from a source layer, or none. -> { fills: the rings
 * of the `fills` layers' polygons, outlines: of the `lines` layers' polygons, lines:
 * their lines } (rings as the tiles have them: outer ones clockwise on screen, holes not)
 */
export function tileShapes(bytes, x, y, z, ids, { fills, lines }) {
  const layers = decodeTile(bytes, [...new Set([...fills, ...lines])]);
  const k = 2 ** z;
  const out = { fills: [], outlines: [], lines: [] };
  for (const [name, layer] of Object.entries(layers)) {
    const want = ids(name);
    if (!want?.size) continue;
    const size = layer.extent;
    const ll = ([px, py]) => [((x + px / size) / k) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / k))) * 180) / Math.PI];
    for (const f of layer.features) {
      if (f.id === undefined || !want.has(f.id) || f.type < 2) continue;
      const rings = geometryLines(f.geometry).map((l) => l.map(ll));
      if (f.type === 3 && fills.includes(name)) out.fills.push(...rings);
      if (lines.includes(name)) out[f.type === 3 ? "outlines" : "lines"].push(...rings);
    }
  }
  return out;
}

let tilejson = null;
const template = (fetchFn) => (tilejson ??= fetchFn(OFM_TILEJSON).then((r) => {
  if (!r.ok) throw new Error(`OpenFreeMap: TileJSON HTTP ${r.status}`);
  return r.json();
}).then((j) => j.tiles[0]).catch((err) => { tilejson = null; throw err; }));

/**
 * Read the basemap's z14 tiles over a box [w, s, e, n] (the browser's HTTP
 * cache has those the map has shown), a few at a time as the map does:
 * `each(bytes, x, y)` for each, but those `skip(x, y)` says are already had.
 * `tiles`: a tile URL template ({z}/{x}/{y}) to read instead of today's build.
 * `zoom`: another zoom's tiles. `onError(x, y, err)`: a tile that can't be read
 * is passed over, not the end of them all.
 * @returns {Promise<{tiles: number, bytes: number}>}
 */
export async function readTiles(bbox, each, { signal, fetch: fetchFn = globalThis.fetch, tiles = null, skip = null, zoom = OFM_ZOOM, onError = null } = {}) {
  const list = tilesOver(bbox, zoom).filter(([x, y]) => !skip?.(x, y));
  if (!list.length) return { tiles: 0, bytes: 0 };
  const url = tiles || (await template(fetchFn));
  let bytes = 0;
  let next = 0;
  const work = async () => {
    while (next < list.length) {
      const [x, y] = list[next++];
      signal?.throwIfAborted();
      try {
        const r = await fetchFn(url.replace("{z}", zoom).replace("{x}", x).replace("{y}", y), { signal });
        if (r.status === 204 || r.status === 404) continue; // nothing there (open sea)
        if (!r.ok) throw new Error(`OpenFreeMap: tile ${zoom}/${x}/${y} HTTP ${r.status}`);
        const b = new Uint8Array(await r.arrayBuffer());
        bytes += b.length;
        each(b, x, y);
      } catch (err) {
        if (!onError || signal?.aborted) throw err;
        onError(x, y, err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, work));
  return { tiles: list.length, bytes };
}

/**
 * The walkable lines in a box [w, s, e, n], from the basemap's z14 tiles
 * (readTiles).
 * @returns {Promise<{features: object[], tiles: number, bytes: number}>}
 */
export async function ofmWalkways(bbox, opts = {}) {
  const features = [];
  const read = await readTiles(bbox, (b, x, y) => features.push(...tileWalkways(b, x, y)), opts);
  return { features, ...read };
}
