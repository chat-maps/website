// SPDX-License-Identifier: AGPL-3.0-only
// relations.bin (#685, goblin-rs relindex.rs): the tile each relation is in, by its id, so a
// relation is found anywhere with neither a tag nor a box (js/goblin/index.js relation).
// Its root, gzipped, then its blocks, each gzipped:
//   root: the count of blocks; then each block's first id (its gap from the one before's;
//   the first's from 0) and its length in the file.
//   block: its relations', by id: each its id's gap from the one before (the first's from
//   the block's first id: 0), then its tile's code, zoom + 16 * (column + 2^zoom * row),
//   times 8, plus its theme (js/goblin/themes.js THEMES): only that theme is read of the tile.
// Every number a varint (7 bits a byte, low first; the top bit: more).
// index.json says where: "relations": { file, root (its length), count, blocks }.
// ways.bin and nodes.bin (#798), the notable ways and nodes: the same, but each entry then
// its block in the tile's theme (#724: 0, the theme isn't in blocks; else its place, from 1).

const varints = (bytes) => {
  const out = [];
  let v = 0, scale = 1;
  for (const b of bytes) {
    v += (b & 127) * scale;
    if (b < 128) { out.push(v); v = 0; scale = 1; } else scale *= 128;
  }
  return out;
};

/** A root's bytes (gunzipped) -> { firsts, starts, lengths }: each block's first id, where
 * it starts in the file (after the root, `rootLength` long) and its length. */
export function decodeRelationsRoot(bytes, rootLength) {
  const n = varints(bytes);
  const count = n[0], firsts = [], starts = [], lengths = [];
  let id = 0, at = rootLength;
  for (let i = 0; i < count; i++) {
    id += n[1 + 2 * i];
    firsts.push(id);
    starts.push(at);
    lengths.push(n[2 + 2 * i]);
    at += n[2 + 2 * i];
  }
  return { firsts, starts, lengths };
}

/** The block a relation would be in (its place in firsts), or -1: before them all. */
export function relationBlock(firsts, id) {
  let lo = 0, hi = firsts.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (firsts[mid] <= id) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

/** A block's bytes (gunzipped), its first id -> the relation `id`'s tile code * 8 + theme, or null. */
export function codeIn(bytes, first, id) {
  const n = varints(bytes);
  let at = first;
  for (let i = 0; i < n.length; i += 2) {
    at += n[i];
    if (at === id) return n[i + 1];
    if (at > id) break;
  }
  return null;
}

/** codeIn's number -> { zoom, col, row, theme }. */
export function tileOf(value) {
  const theme = value % 8, code = Math.floor(value / 8);
  const zoom = code % 16, n = Math.floor(code / 16), side = 2 ** zoom;
  return { zoom, col: n % side, row: Math.floor(n / side), theme };
}

/** A ways.bin or nodes.bin block's bytes (gunzipped), its first id -> `id`'s [tile code *
 *  8 + theme, its block (0: none; else its place, from 1)], or null. */
export function entryIn(bytes, first, id) {
  const n = varints(bytes);
  let at = first;
  for (let i = 0; i < n.length; i += 3) {
    at += n[i];
    if (at === id) return [n[i + 1], n[i + 2]];
    if (at > id) break;
  }
  return null;
}
