// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's plain buildings come as a point inside each, and their size
// ("@pt": the bigger side, rounded up to a power of two metres, as that power), not
// their shapes (tools/goblin-rs tilepoint.rs, issue #227). Their outlines are the
// basemap's: the polygon under that point in its z14 tile, which the tiles have for
// every building though not its ID. withOutlines reads those tiles (the browser's
// HTTP cache has those the map has shown) and gives each building its outline, as long
// as that's at most `maxTiles` tiles; past that, they stay points, drawn as dots, until
// the map is zoomed in on them (outlinesInView).

import { decodeTile, geometryLines } from "./mvt.js";
import { readTiles, OFM_ZOOM } from "./ofmways.js";

/** The most tiles a query's buildings' outlines are read from (~90 KB each). */
export const MAX_OUTLINE_TILES = 32;
const K = 2 ** OFM_ZOOM;

const tileOf = ([lng, lat]) => {
  const x = ((lng + 180) / 360) * K;
  const y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * K;
  return [Math.floor(x), Math.floor(y), x, y];
};
const shoelace = (r) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return a / 2; };
function inRing([x, y], r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * A tile's buildings as polygon parts, in its own units: { extent, parts: [{ rings
 * (the outer one first), area }] }. The tiles merge a block's buildings into one
 * feature (one ID for them all): a part is one building.
 */
export function buildingParts(bytes) {
  const layer = decodeTile(bytes, ["building"]).building;
  if (!layer) return { extent: 4096, parts: [] };
  const parts = [];
  for (const f of layer.features) {
    if (f.type !== 3) continue;
    let part = null;
    for (const r of geometryLines(f.geometry)) {
      const a = shoelace(r);
      // (Outer rings go clockwise on screen, y down: a positive area; holes the other way.)
      if (a > 0) parts.push((part = { rings: [r], area: a }));
      else if (part) { part.rings.push(r); part.area += a; }
    }
  }
  return { extent: layer.extent, parts };
}

/** The part a point (tile units) is in: of several, a building's biggest (its outline over its parts), a building:part's smallest. */
export function partAt(parts, p, isPart = false) {
  let best = null;
  for (const q of parts) {
    if (!inRing(p, q.rings[0]) || q.rings.slice(1).some((h) => inRing(p, h))) continue;
    if (!best || (isPart ? q.area < best.area : q.area > best.area)) best = q;
  }
  return best;
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
function toLngLat(rings, tx, ty, extent) {
  const lng = (px) => r6(((tx + px / extent) / K) * 360 - 180);
  const lat = (py) => r6((Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / K))) * 180) / Math.PI);
  // GeoJSON's outer rings go anticlockwise: the tile's, with y flipped.
  return rings.map((r) => r.map(([x, y]) => [lng(x), lat(y)]));
}

/** A building still drawn as a point, waiting for its outline from the tiles. */
export const waiting = (f) => f.properties["@pt"] !== undefined && f.geometry?.type === "Point";

/**
 * The buildings among `features` (those still points) with their outlines, read from
 * the z14 tiles under them, if that's at most maxTiles tiles. Changes the features;
 * returns { tiles, bytes, left } (left: still points, past maxTiles or not found).
 */
export async function outlineBuildings(features, { maxTiles = MAX_OUTLINE_TILES, signal, fetch, tiles } = {}) {
  const want = new Map();
  for (const f of features) {
    if (!waiting(f)) continue;
    const [tx, ty, x, y] = tileOf(f.geometry.coordinates);
    const k = `${tx},${ty}`;
    if (!want.has(k)) want.set(k, []);
    want.get(k).push([f, x - tx, y - ty]);
  }
  const all = [...want.values()].reduce((n, l) => n + l.length, 0);
  if (!want.size || want.size > maxTiles) return { tiles: 0, bytes: 0, left: all };
  let w = 180, s = 90, e = -180, n = -90;
  for (const l of want.values()) for (const [f] of l) { const [x, y] = f.geometry.coordinates; w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  let found = 0;
  const read = await readTiles([w, s, e, n], (bytes, tx, ty) => {
    const { extent, parts } = buildingParts(bytes);
    for (const [f, fx, fy] of want.get(`${tx},${ty}`)) {
      const part = partAt(parts, [fx * extent, fy * extent], f.properties["building:part"] !== undefined && f.properties.building === undefined);
      if (!part) continue;
      f.geometry = { type: "Polygon", coordinates: toLngLat(part.rings, tx, ty, extent) };
      found++;
    }
  }, { signal, fetch, tiles, skip: (x, y) => !want.has(`${x},${y}`) });
  return { tiles: read.tiles, bytes: read.bytes, left: all - found };
}

/** A query's result (a FeatureCollection with stats), its buildings' outlines in it (outlineBuildings). */
export async function withOutlines(fc, opts = {}) {
  if (!fc?.features?.some(waiting)) return fc;
  const r = await outlineBuildings(fc.features, opts);
  fc.stats = { ...fc.stats, outlineTiles: r.tiles, outlineBytes: r.bytes, outlinesLeft: r.left };
  return fc;
}

/** Of `features`, the buildings still points inside a box [w, s, e, n] (for outlinesInView). */
export const waitingIn = (features, [w, s, e, n]) => features.filter((f) => waiting(f) && f.geometry.coordinates[0] >= w && f.geometry.coordinates[0] <= e && f.geometry.coordinates[1] >= s && f.geometry.coordinates[1] <= n);
