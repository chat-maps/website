// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's tile entries, in binary (#329): what index.json's `tiles` list says,
// in under half the bytes (packed, the planet's 3.2 MB -> 1.35 MB at goblin-9). A tile's
// box is its place on the grid's (zoom, column, row), its offset the sum of the sizes
// before it, its bytes the sum of its own.
// Columns of unsigned LEB128 varints (signed ones zigzagged), one after another: the
// tiles' tips (from the one before), zooms, columns and rows (from the one before at
// that zoom), features, heads, way names, huge shapes, each theme's chunk, then their
// poi pieces (how many, then each's size; poi's chunk is their sum), then each other theme's
// blocks (#724: how many, by theme then tile; 0, none), then each block's size and box
// (blockBox's four bytes; a theme's chunk is its blocks'), a routes block's then its points'
// box too (four more), then each poi piece's box (#1364: four bytes) and the area of the tile
// it's of (#1390: one; none said, its own place). Then packed.
// (Version 5: the one written. 4, before goblin-17: the pieces without areas; 3, goblin-14's: nor boxes.)
import { bboxFromBox, tileBounds, columnFromX, rowFromY, xFromLon, yFromLat } from "../gob/mercator.js";

export const TILES_BIN = 5; // (its version)
const ROUTES = 6;
const r5 = (v) => Math.round(v * 1e5) / 1e5 + 0; // (+ 0: not -0)
/** A tile's box, as index.json has it (goblin-rs). */
export const boxOf = (zoom, col, row) => bboxFromBox(tileBounds(zoom, col, row)).map(r5);

/** A tile's column and row, by its zoom and box. */
export function cellOf(zoom, [w, s, e, n]) {
  return zoom ? [columnFromX(xFromLon((w + e) / 2), zoom), rowFromY(yFromLat((s + n) / 2), zoom)] : [0, 0];
}

/** A block's box (#724, goblin-rs themed.rs blocks_box) in degrees, from its four bytes
 *  on its tile's scale: from a tile's width before it (1 each, 85 a tile) to two after; 0
 *  west or south and 255 east or north, unbounded. It holds its records' boxes. */
export function blockBox(tile, [w, s, e, n]) {
  const x = (q) => tile[0] + (q / 85 - 1) * (tile[2] - tile[0]), y = (q) => tile[1] + (q / 85 - 1) * (tile[3] - tile[1]);
  return [w ? x(w) : -Infinity, s ? y(s) : -Infinity, e === 255 ? Infinity : x(e), n === 255 ? Infinity : y(n)];
}

const zig = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const unzig = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

/** index.json's tiles (each with tip, zoom, bbox, features, head, wayNames, big, chunks,
 *  maybe pieces, pieceBoxes (none: unbounded) and pieceAreas; offset and bytes as they'd be summed) -> the bytes before packing. */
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
    const [col, row] = cellOf(t.zoom, t.bbox);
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
    if (t.pieceBoxes && t.pieceBoxes.length !== t.pieces?.length) throw new Error(`tiles.bin: tile ${t.tip}'s pieces' boxes aren't one each`);
    offset += bytes;
  }
  for (const f of ["features", "head", "wayNames", "big"]) for (const t of tiles) put(t[f] || 0);
  for (let i = 0; i < themes; i++) for (const t of tiles) put(i === 0 && t.pieces ? 0 : t.chunks[i]);
  for (const t of tiles) put(t.pieces ? t.pieces.length : 0);
  for (const t of tiles) for (const p of t.pieces || []) put(p);
  for (const t of tiles) for (const b of t.blocks?.[ROUTES] || []) if (b.length !== 9) throw new Error(`tiles.bin: tile ${t.tip}'s routes block has no points box`);
  for (const t of tiles) for (let i = 1; i < themes; i++) if (t.blocks?.[i]?.length && t.blocks[i].reduce((a, b) => a + b[0], 0) !== t.chunks[i]) throw new Error(`tiles.bin: tile ${t.tip}'s blocks aren't its theme ${i}`);
  for (let i = 1; i < themes; i++) for (const t of tiles) put(t.blocks?.[i]?.length || 0);
  for (const t of tiles) for (let i = 1; i < themes; i++) for (const b of t.blocks?.[i] || []) for (const v of b) put(v);
  for (const t of tiles) for (let j = 0; j < (t.pieces?.length || 0); j++) out.push(...(t.pieceBoxes?.[j] || [0, 0, 255, 255]), t.pieceAreas?.[j] ?? j);
  return Uint8Array.from(out);
}

/** The bytes (unpacked) -> index.json's tiles, as encodeTiles took them. */
export function decodeTiles(bytes) {
  let at = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[at++]; n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const version = get();
  // (Before #818 each piece had a version by what's in it: 2, no routes blocks with their points'
  // boxes; 1, no blocks at all. planet-20261224c's are all 3, #785: those and on, no more.)
  if (version < 3 || version > TILES_BIN) throw new Error(`tiles.bin: version ${version}: this reads 3 to ${TILES_BIN} only (a build since 2026-12-23, #785)`);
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
  const nb = [];
  for (let i = 1; i < themes; i++) tiles.forEach((t, k) => { (nb[k] ||= [])[i] = get(); });
  tiles.forEach((t, k) => {
    if (!nb[k]?.some(Boolean)) return;
    t.blocks = Array.from({ length: themes }, (_, i) => Array.from({ length: (i && nb[k][i]) || 0 }, () => Array.from({ length: i === ROUTES ? 9 : 5 }, get)));
  });
  if (version > 3) {
    for (const t of tiles) {
      if (!t.pieces) continue;
      if (version > 4) t.pieceAreas = [];
      t.pieceBoxes = t.pieces.map(() => { const b = [...bytes.subarray(at, (at += 4))]; if (version > 4) t.pieceAreas.push(bytes[at++]); return b; });
    }
  }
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

// ---------- pieces (#506) ----------
// tiles.bin is read whole (the planet's, 1.9 MB), even for one city's tiles. Its pieces:
// each zoom-PIECE_ZOOM cell's tiles (side by side in the list: the build's order), and a
// first piece of the tiles above that zoom (every box's), each packed on its own, side by
// side in tiles.pieces.bin; index.json's `tiles.pieces` says where (piecesRoot). A piece:
// its tiles' places in the list (runs of neighbours: how many before, how many), each
// run's offset in the pack, then the tiles as encodeTiles has them.
// With the pack's parts (#584: `tiles.pieces.parts`, how many there are), after the runs, each
// run's parts: from the one its first byte is in to the one after its last byte's (where
// that one ends), as the first's number, how many, how far the run starts into it, and
// each start after from the one before. A visit then reads only its tiles' parts' starts,
// not the planet's 12,829 in index.json.
export const PIECE_ZOOM = 6;
const varints = () => {
  const out = [];
  const put = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`tiles.bin: not a size: ${n}`);
    for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    out.push(n);
  };
  return { out, put };
};

/** index.json's tiles -> its pieces, in their order: [{ cell: [col, row] (null: the tiles
 *  above PIECE_ZOOM), at: [their places in the list] }]. */
export function piecesOf(tiles, zoom = PIECE_ZOOM) {
  const low = { cell: null, at: [] }, cells = new Map(), list = [];
  tiles.forEach((t, i) => {
    if (t.zoom < zoom) return void low.at.push(i);
    const x = xFromLon((t.bbox[0] + t.bbox[2]) / 2), y = yFromLat((t.bbox[1] + t.bbox[3]) / 2);
    const cell = [columnFromX(x, zoom), rowFromY(y, zoom)], key = cell.join("/");
    let p = cells.get(key);
    if (!p) cells.set(key, (p = { cell, at: [] })) && list.push(p);
    else if (p.at.at(-1) !== i - 1) throw new Error(`tiles.bin: cell ${key}'s tiles aren't side by side`);
    p.at.push(i);
  });
  return [low, ...list];
}

// The part (its number) a pack's byte `at` is in: the last of `starts` at or before it.
const partOf = (starts, at) => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
  return lo;
};

/** A piece's tiles (index.json's, at their places `at` in the list) -> its bytes, before packing.
 *  starts: the pack's parts' (#584), to put theirs in it; null, none. */
export function encodePiece(tiles, at, themes, starts = null) {
  const { out, put } = varints();
  const runs = [];
  at.forEach((i, k) => (k && at[k - 1] === i - 1 ? runs.at(-1).n++ : runs.push({ i, n: 1 })));
  put(runs.length);
  let end = 0;
  for (const r of runs) { put(r.i - end); put(r.n); put(tiles[r.i].offset); end = r.i + r.n; }
  if (starts) {
    for (const r of runs) {
      const from = tiles[r.i].offset, last = tiles[r.i + r.n - 1], to = last.offset + last.bytes;
      const a = partOf(starts, from), b = Math.min(Math.max(a, partOf(starts, to - 1)) + 1, starts.length - 1);
      put(a); put(b - a + 1); put(from - starts[a]);
      for (let j = a + 1; j <= b; j++) put(starts[j] - starts[j - 1]);
    }
  }
  let offset = 0;
  const own = at.map((i) => { const t = { ...tiles[i], offset }; offset += t.bytes; return t; });
  return Uint8Array.from([...out, ...encodeTiles(own, themes)]);
}

/** A piece's bytes (unpacked) -> its tiles, each with `at`, its place in the list. With
 *  parts (#584): { tiles, parts: [[its number, its start], …] }. */
export function decodePiece(bytes, parts = false) {
  let p = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[p++]; n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const runs = [];
  let end = 0;
  for (let k = get(); k > 0; k--) { const i = end + get(), n = get(); runs.push({ i, n, offset: get() }); end = i + n; }
  const starts = [];
  if (parts) {
    for (const r of runs) {
      const a = get(), n = get();
      let start = r.offset - get();
      for (let j = 0; j < n; j++) { if (j) start += get(); starts.push([a + j, start]); }
    }
  }
  const tiles = decodeTiles(bytes.subarray(p));
  let k = 0;
  for (const r of runs) {
    let offset = r.offset;
    for (let j = 0; j < r.n; j++, k++) { tiles[k].at = r.i + j; tiles[k].offset = offset; offset += tiles[k].bytes; }
  }
  if (k !== tiles.length) throw new Error("tiles.bin: a piece's runs aren't its tiles");
  return parts ? { tiles, parts: starts } : tiles;
}

/** A piece's box: its cell's, or (the tiles above the pieces' zoom) the world's. */
export const pieceBox = (zoom, cell) => (cell ? boxOf(zoom, cell[0], cell[1]) : boxOf(0, 0, 0));

// ---------- order (#432) ----------
// A sidecar's tiles in the order of the quadtree (goblin-rs themed):
// each tile before the tiles in it, and a cell's four in the order of a Hilbert curve
// (#529), so any cell's tiles are side by side, and the cells after one another are
// neighbours on the ground. Not by their numbers (tips): those are reshuffled from one
// GOB to the next, their places not.
/** A tile's quadkey: a digit a zoom, its cell's place on the curve in the cell above. */
export function quadkey(t) {
  if (!t.zoom) return "";
  const x = xFromLon((t.bbox[0] + t.bbox[2]) / 2), y = yFromLat((t.bbox[1] + t.bbox[3]) / 2);
  let col = columnFromX(x, t.zoom), row = rowFromY(y, t.zoom), k = "";
  for (let s = 1 << (t.zoom - 1); s > 0; s >>= 1) {
    const rx = col & s ? 1 : 0, ry = row & s ? 1 : 0;
    k += (3 * rx) ^ ry;
    col &= s - 1; row &= s - 1;
    if (!ry) {
      if (rx) { col = s - 1 - col; row = s - 1 - row; }
      [col, row] = [row, col];
    }
  }
  return k;
}
/** Tiles (index.json's) in that order: a new list. */
export function inTileOrder(tiles) {
  return tiles.map((t) => [quadkey(t), t]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, t]) => t);
}
