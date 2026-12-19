// SPDX-License-Identifier: AGPL-3.0-only
// A pack in parts, each small enough that a cold read anywhere in it is quick (#339:
// on a miss, the CDN reads a file from its start to the range asked for). A list of
// parts is [{ file, start }], start its first byte's offset in the whole pack; as
// written, where their names are STEM.N.pack, just the starts.

/** A list of parts as written -> [{ file, start }]. */
export const partsOf = (list, stem) => list.map((p, i) => (typeof p === "number" ? { file: `${stem}.${i}.pack`, start: p } : p));

/** [{ file, start }] -> as written: the starts alone, if the names are STEM.N.pack. */
export const writtenParts = (parts, stem) => (parts.every((p, i) => p.file === `${stem}.${i}.pack`) ? parts.map((p) => p.start) : parts);

/** The index of the part holding the pack's byte `at`: the last that starts at or before it. */
export function partIndex(parts, at) {
  let lo = 0, hi = parts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (parts[mid].start <= at) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** The part holding the pack's byte `at`: the last that starts at or before it. */
export const partAt = (parts, at) => parts[partIndex(parts, at)];

// Each part at most this many bytes, by default (goblin-rs themed, kinds and columns: PART_MAX).
export const PART_MAX = 4e6;

/** Where a pack in the quadtree's order is cut (tools/goblin/cellparts.mjs, #432): its tiles'
 *  sizes and quadkeys (js/goblin/tilesbin.js) -> each part's [from, to) of them: a cell's
 *  tiles together if they fit in `max` (or are one tile), else its own tile, then each of
 *  its four cells' the same way. */
export function cellCuts(sizes, keys, max) {
  const cuts = [];
  const sum = [0];
  for (const n of sizes) sum.push(sum.at(-1) + n);
  const walk = (a, b, k) => {
    if (a === b) return;
    if (sum[b] - sum[a] <= max || b - a === 1) return void cuts.push([a, b]);
    let i = a;
    if (keys[i] === k) cuts.push([i, ++i]); // (the cell's own tile)
    for (const d of "0123") {
      let j = i;
      while (j < b && keys[j].startsWith(k + d)) j++;
      walk(i, j, k + d);
      i = j;
    }
    if (i !== b) throw new Error(`cellparts: the tiles of cell "${k}" aren't all in it`);
  };
  walk(0, sizes.length, "");
  return cuts;
}
