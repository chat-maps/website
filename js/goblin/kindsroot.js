// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy's root (tools/goblin/kindspieces.mjs, #506) in binary (#584): its parts'
// starts and its top refs, the most of kinds.root.json (on the planet 31 of its 40 kB,
// packed), as unsigned LEB128 varints (signed ones zigzagged); the rest as JSON before
// them. Packed, kinds.root.bin:
//   the JSON's length and the JSON (version, keys, file, count, ends (before #1549; since, the
//   split's firsts), split: all but parts, refs
//   and lengths; and big, the few top refs' big refs that have them, by the ref's place
//   in refs), the parts' starts (how many, the most one is from the one before, then
//   each's distance from the one before short of that: parts are filled to about
//   PART_MAX, so these are small), the top
//   refs (how many, then each: its box's corners in cells of the tile grid (js/goblin/
//   codec.js fromCell), rounded out, from the one before's, its at
//   from the one before's end, its length, level, base and dirBase, and its names' first
//   from the one before's last and how many after, and, where the JSON says `most`, the most
//   its pois' size can be, as an area code: #856; and where it says `pop`, the most its
//   pois' popularity is: #869; and `long`, the longest line_length() of any can be, as an
//   area code: #1267), and each piece's length. And where the JSON says `split` (#1512, tools/goblin/
//   kindssplit.mjs): how many pieces of names, and each's length; how many buckets of the
//   summaries' keys, and each's length; and the length of the piece of the rest.
// A top ref as the root has it: [box, at, length, null (its summary, in its piece), level,
// big, base, dirBase, [first, last] of the names(, most(, pop(, null, long)))]
// (no pop, null; [11], in a list, is a block's coarse twin: tools/goblin-rs kinds.rs ref_json).
// Its box, read back, holds the one written, to within a cell (~0.6 m) more each side, and no
// further north or south than the map (85.0511°): it says which pieces a query reads, and a
// cell's more reads none for nothing.

import { CELL, fromCell } from "./codec.js";

const zig = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const unzig = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

// A box's corners as cells, rounded out (west and south down, east and north up): the
// most (or least) cell whose point is at or past it, so a box read back is written back
// the same.
const MAP_WIDTH = 4294967294.9999, MAX_LAT = 85.0511287;
const gx = (lon) => (lon * MAP_WIDTH) / 360;
const gy = (lat) => (Math.log(Math.tan(((lat + 90) * Math.PI) / 360)) * MAP_WIDTH) / (Math.PI * 2);
const lonOf = (x) => fromCell(x, 0)[0], latOf = (y) => fromCell(0, y)[1];
function down(v, of, at) {
  let c = Math.floor(at(v) / CELL);
  while (of(c) > v) c--;
  while (of(c + 1) <= v) c++;
  return c;
}
const up = (v, of, at) => { const c = down(v, of, at); return of(c) < v ? c + 1 : c; };
const clamp = (lat) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
const boxCells = ([w, s, e, n]) => [down(w, lonOf, gx), down(clamp(s), latOf, gy), up(e, lonOf, gx), up(clamp(n), latOf, gy)];
const cellsBox = ([w, s, e, n]) => [lonOf(w), latOf(s), lonOf(e), latOf(n)];

/** Whether a root (kinds.root.json's object) can be written so: its refs as above. */
export const binaryRoot = (root) => Array.isArray(root.parts) && root.parts.every((p) => typeof p === "number") && root.refs.every((r) => (r.length === 9 || (r.length >= 10 && r.length <= 13 && r.slice(9).every((n) => n === null || Number.isSafeInteger(n)))) && r.length === root.refs[0].length && r[3] === null && Array.isArray(r[5]) && r[0].every(Number.isFinite));

/** kinds.root.json's object -> its bytes, before packing. */
export function encodeRoot(root) {
  if (!binaryRoot(root)) throw new Error("kinds root: not one binary can say");
  const out = [];
  const put = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`kinds root: not a size: ${n}`);
    for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    out.push(n);
  };
  const { parts, refs, lengths, split, ...rest } = root;
  const big = Object.fromEntries(refs.flatMap((r, i) => (r[5].length ? [[i, r[5]]] : [])));
  const sized = refs.length > 0 && refs[0].length >= 10, popular = refs[0]?.[10] != null, long = refs[0]?.length === 13;
  const json = new TextEncoder().encode(JSON.stringify({ ...rest, ...(split && { split: { names: split.names, sums: split.sums, every: split.every, ...(split.version > 1 && { version: split.version }), ...(split.firsts && { firsts: split.firsts }) } }), ...(Object.keys(big).length && { big }), ...(sized && { most: true }), ...(popular && { pop: true }), ...(long && { long: true }) }));
  put(json.length);
  for (const b of json) out.push(b); // (not push(...json): more arguments than a call takes, when it's long)
  const gaps = parts.map((s, i) => s - (i ? parts[i - 1] : 0)), most = Math.max(0, ...gaps);
  put(parts.length); put(most);
  for (const g of gaps) put(most - g);
  put(refs.length);
  let box = [0, 0, 0, 0], end = 0, last = 0;
  for (const [b, at, length, , level, , base, dirBase, [lo, hi], m, p, , l] of refs) {
    const q = boxCells(b);
    q.forEach((v, k) => put(zig(v - box[k])));
    box = q;
    put(zig(at - end)); put(length); put(level); put(base); put(dirBase);
    end = at + length;
    put(zig(lo - last)); put(hi - lo);
    if (sized) put(m);
    if (popular) put(p);
    if (long) put(l);
    last = hi;
  }
  put(lengths.length);
  for (const n of lengths) put(n);
  if (split) {
    for (const l of [split.nameLengths, split.bucketLengths]) { put(l.length); for (const n of l) put(n); }
    put(split.restLength);
  }
  return Uint8Array.from(out);
}

/** Its bytes (unpacked) -> kinds.root.json's object, as encodeRoot took it. */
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
