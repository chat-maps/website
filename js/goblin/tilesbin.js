// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's tile entries, in binary (#329): what index.json's `tiles` list says,
// in under half the bytes (gzipped, the planet's 3.2 MB -> 1.35 MB at goblin-9). A tile's
// box is its place on the grid's (zoom, column, row), its offset the sum of the sizes
// before it, its bytes the sum of its own.
// Columns of unsigned LEB128 varints (signed ones zigzagged), one after another: the
// tiles' tips (from the one before), zooms, columns and rows (from the one before at
// that zoom), features, heads, way names, huge shapes, each theme's chunk, then their
// poi pieces (how many, then each's size; poi's chunk is their sum). Then gzipped.
import { bboxFromBox, tileBounds, columnFromX, rowFromY, xFromLon, yFromLat } from "../gob/mercator.js";

export const TILES_BIN = 1; // (its version)
const r5 = (v) => Math.round(v * 1e5) / 1e5 + 0; // (+ 0: not -0)
/** A tile's box, as index.json has it (tools/goblin/build.mjs). */
export const boxOf = (zoom, col, row) => bboxFromBox(tileBounds(zoom, col, row)).map(r5);

const zig = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const unzig = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

/** index.json's tiles (each with tip, zoom, bbox, features, head, wayNames, big, chunks,
 *  maybe pieces; offset and bytes as they'd be summed) -> the bytes before gzip. */
export function encodeTiles(tiles, themes) {
  const out = [];
  const put = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`tiles.bin: not a size: ${n}`);
    for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    out.push(n);
  };
  put(TILES_BIN); put(tiles.length); put(themes);
  let tip = 0;
  for (const t of tiles) { put(zig(t.tip - tip)); tip = t.tip; }
  for (const t of tiles) put(t.zoom);
  const at = [];
  const place = tiles.map((t) => {
    const x = xFromLon((t.bbox[0] + t.bbox[2]) / 2), y = yFromLat((t.bbox[1] + t.bbox[3]) / 2);
    const col = t.zoom ? columnFromX(x, t.zoom) : 0, row = t.zoom ? rowFromY(y, t.zoom) : 0;
    const box = boxOf(t.zoom, col, row);
    if (box.some((v, i) => v !== t.bbox[i])) throw new Error(`tiles.bin: tile ${t.tip}'s box isn't its grid's: ${t.bbox} against ${box}`);
    return [col, row];
  });
  for (const k of [0, 1]) {
    at.length = 0;
    tiles.forEach((t, i) => { put(zig(place[i][k] - (at[t.zoom] ?? 0))); at[t.zoom] = place[i][k]; });
  }
  let offset = 0;
  for (const t of tiles) {
    const bytes = t.head + (t.wayNames || 0) + t.chunks.reduce((a, c) => a + c, 0) + (t.big || 0);
    if (t.offset !== offset || t.bytes !== bytes) throw new Error(`tiles.bin: tile ${t.tip}'s offset or bytes aren't the sums`);
    if (t.chunks.length !== themes) throw new Error(`tiles.bin: tile ${t.tip} has ${t.chunks.length} chunks`);
    if (t.pieces && t.pieces.reduce((a, c) => a + c, 0) !== t.chunks[0]) throw new Error(`tiles.bin: tile ${t.tip}'s pieces aren't its poi`);
    offset += bytes;
  }
  for (const f of ["features", "head", "wayNames", "big"]) for (const t of tiles) put(t[f] || 0);
  for (let i = 0; i < themes; i++) for (const t of tiles) put(i === 0 && t.pieces ? 0 : t.chunks[i]);
  for (const t of tiles) put(t.pieces ? t.pieces.length : 0);
  for (const t of tiles) for (const p of t.pieces || []) put(p);
  return Uint8Array.from(out);
}

/** The bytes (gunzipped) -> index.json's tiles, as encodeTiles took them. */
export function decodeTiles(bytes) {
  let at = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[at++]; n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const version = get();
  if (version !== TILES_BIN) throw new Error(`tiles.bin: version ${version}`);
  const n = get(), themes = get();
  const tiles = Array.from({ length: n }, () => ({}));
  let tip = 0;
  for (const t of tiles) t.tip = tip += unzig(get());
  for (const t of tiles) t.zoom = get();
  const cols = [], rows = [];
  for (const list of [cols, rows]) {
    const last = [];
    for (const t of tiles) { const v = (last[t.zoom] ?? 0) + unzig(get()); last[t.zoom] = v; list.push(v); }
  }
  for (const f of ["features", "head", "wayNames", "big"]) for (const t of tiles) t[f] = get();
  for (const t of tiles) t.chunks = [];
  for (let i = 0; i < themes; i++) for (const t of tiles) t.chunks.push(get());
  const counts = tiles.map(() => get());
  tiles.forEach((t, i) => {
    if (counts[i]) { t.pieces = Array.from({ length: counts[i] }, get); t.chunks[0] = t.pieces.reduce((a, c) => a + c, 0); }
  });
  let offset = 0;
  tiles.forEach((t, i) => {
    t.bbox = boxOf(t.zoom, cols[i], rows[i]);
    t.offset = offset;
    t.bytes = t.head + t.wayNames + t.chunks.reduce((a, c) => a + c, 0) + t.big;
    offset += t.bytes;
  });
  if (at !== bytes.length) throw new Error("tiles.bin: bytes left over");
  return tiles;
}
