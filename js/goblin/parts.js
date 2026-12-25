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

// Each part at most this many bytes, by default (goblin-rs themed, kinds and columns: PART_MAX; the tile packs, cellparts, twice that).
export const PART_MAX = 4e6;
