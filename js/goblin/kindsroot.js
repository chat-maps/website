// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy's root (#506) in binary (#584), as tools/goblin-rs kindspieces.rs writes it:
// its parts' starts and its top refs, as unsigned LEB128 varints (signed ones zigzagged); the
// rest as JSON before them. Packed, kinds.root.bin:
//   the JSON's length and the JSON (version, keys, covers, count, split: its files, every,
//   version and firsts, #1549; and big, the few top refs' big refs that have them, by the
//   ref's place in refs), the parts' starts (how many, the most one is from the one before,
//   then each's distance from the one before short of that: parts are filled to about
//   PART_MAX, so these are small), the top refs (how many, then each: its box's corners in
//   cells of the tile grid (js/goblin/codec.js fromCell), rounded out, from the one before's,
//   its at from the one before's end, its length, level, base and dirBase, and its names'
//   first from the one before's last and how many after, and, where the JSON says `most`, the
//   most its pois' size can be, as an area code: #856; and where it says `pop`, the most its
//   pois' popularity is: #869; and `long`, the longest line_length() of any can be, as an
//   area code: #1267), how many pieces of top refs' own (none, since #1549: 0), then the
//   split's (#1512): how many pieces of names, and each's length; how many buckets of the
//   summaries' keys, and each's length; and the length of the piece of the rest.
// A top ref as the root has it: [box, at, length, null (its summary, in its piece), level,
// big, base, dirBase, [first, last] of the names(, most(, pop(, null, long)))]
// (no pop, null; [11], in a list, is a block's coarse twin: tools/goblin-rs kinds.rs ref_json).
// Its box, read back, holds the one written, to within a cell (~0.6 m) more each side, and no
// further north or south than the map (85.0511°): it says which pieces a query reads, and a
// cell's more reads none for nothing.

import { fromCell } from "./codec.js";

const unzig = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
const lonOf = (x) => fromCell(x, 0)[0], latOf = (y) => fromCell(0, y)[1];
const cellsBox = ([w, s, e, n]) => [lonOf(w), latOf(s), lonOf(e), latOf(n)];

/** Its bytes (unpacked) -> the root: as tools/goblin-rs kindspieces.rs wrote it. */
export function decodeRoot(bytes) {
  let at = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[at++]; n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const n = get();
  const { big = {}, most: sized = false, pop: popular = false, long = false, split: said, ...rest } = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + n)));
  at += n;
  const parts = [];
  for (let k = get(), most = get(), s = 0; k > 0; k--) parts.push((s += most - get()));
  const refs = [];
  let box = [0, 0, 0, 0], end = 0, last = 0;
  for (let k = get(); k > 0; k--) {
    box = box.map((v) => v + unzig(get()));
    const r0 = end + unzig(get()), length = get(), level = get(), base = get(), dirBase = get();
    end = r0 + length;
    const lo = last + unzig(get()), hi = lo + get();
    last = hi;
    const ref = [cellsBox(box), r0, length, null, level, big[refs.length] || [], base, dirBase, [lo, hi]];
    if (sized) ref.push(get());
    if (popular) ref.push(get());
    if (long) ref.push(...(popular ? [] : [null]), null, get());
    refs.push(ref);
  }
  const lengths = [];
  for (let k = get(); k > 0; k--) lengths.push(get());
  let split;
  if (said) {
    const list = () => { const l = []; for (let k = get(); k > 0; k--) l.push(get()); return l; };
    const nameLengths = list(), bucketLengths = list();
    split = { ...said, nameLengths, bucketLengths, restLength: get() };
  }
  if (at !== bytes.length) throw new Error("kinds root: bytes left over");
  return { ...rest, ...(split && { split }), parts, refs, lengths };
}
