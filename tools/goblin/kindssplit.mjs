// The by-kind copy's pieces, split (#1512): what a query with a tag needs of them, apart
// (tools/goblin/kindspieces.mjs writes it; tools/sql-rs kinds.rs and js/goblin/index.js read
// it). A query with a kind's tag needs only its kind's name, to know which kinds it is; one
// with more, or with no kind's tag, only those tags' keys of the top refs' summaries.
//   kinds.names.bin: the kinds' names, in order, EVERY a piece, newline-joined; packed. (Which
//   piece a name is in: each piece's first, the root's split's `firsts`, #1549. Before, the top
//   refs' first and last names, the root's `ends`, and their places among the names.)
//   kinds.sums.bin: the keys of the summaries in buckets, by their hash (bucketOf), a piece
//   each: for each of its keys, what each top ref has of it (from its own entries or its
//   group's); then a piece of what each has of the rest (the summary's entries for any key
//   it doesn't name), and each's types and themes. Unsigned LEB128 varints: a bucket's piece,
//   how many keys, each (its length in bytes, and it, then its list); the rest's, its list,
//   then how many refs, each (its place from the one before's, its types, its themes). A
//   list: how many values, each (its length in bytes, and it), then how many refs, each (its
//   place from the one before's, how many entries, and each: 0 for none, 1 for some value it
//   doesn't name, else the value's place, from 2; its types, themes, and which of the two
//   "if not" it has, 1 and 2, and them). Packed. (Version 2, #1549: all a summary has, so the
//   map reads these, not kinds.pieces.bin, for a filter with no kind's tag. Version 1 had
//   each entry's value alone, and no types or themes.)
// The root (js/goblin/kindsroot.js) says each piece's length.
import { packSync } from "./pack.mjs";

import { bucketOf } from "../../js/goblin/kindssums.js";

export { bucketOf };
export const EVERY = 512;
export const VERSION = 2;

/** Each piece of names' first (#1549): which pieces a key's names are in. */
export const nameFirsts = (kinds) => kinds.filter((_, i) => i % EVERY === 0);

/** kinds (their names, in order) and each top ref's summary -> { names, sums } (their files'
 *  bytes) and split (what the root says of them). */
export function splitOf(kinds, summaries) {
  const nameBufs = [];
  for (let i = 0; i < kinds.length; i += EVERY) nameBufs.push(packSync(kinds.slice(i, i + EVERY).join("\n")));
  // (A summary: [types, themes, { key: entries }, [[keys, entries]…], entries of the rest];
  // an entry's first, its value: a string, null for none, else some value not named.)
  const byKey = new Map(), rest = [], all = [];
  summaries.forEach((s, i) => {
    if (!Array.isArray(s) || !s[2] || !Array.isArray(s[3])) return;
    all.push([i, s[0], s[1]]);
    const add = (k, es) => { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push([i, es || []]); };
    for (const [k, es] of Object.entries(s[2])) add(k, es);
    for (const [ks, es] of s[3]) for (const k of ks) add(k, es);
    rest.push([i, s[4] || []]);
  });
  const out = [], put = (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`kinds sums: not a size: ${n}`);
    for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128);
    out.push(n);
  };
  const text = (v) => { const b = new TextEncoder().encode(v); put(b.length); for (const x of b) out.push(x); };
  const list = (l) => {
    const strings = [...new Set(l.flatMap(([, es]) => es.map((e) => e[0]).filter((x) => typeof x === "string")))].sort();
    const place = new Map(strings.map((v, k) => [v, k + 2]));
    put(strings.length);
    strings.forEach(text);
    put(l.length);
    let last = 0;
    for (const [i, es] of l) {
      put(i - last); last = i; put(es.length);
      for (const e of es) {
        put(e[0] === null ? 0 : typeof e[0] === "string" ? place.get(e[0]) : 1);
        put(e[1]); put(e[2]);
        put((e[3] !== undefined ? 1 : 0) | (e[4] !== undefined ? 2 : 0));
        if (e[3] !== undefined) put(e[3]);
        if (e[4] !== undefined) put(e[4]);
      }
    }
  };
  const piece = (write) => { out.length = 0; write(); return packSync(Uint8Array.from(out)); };
  const n = Math.max(1, byKey.size), buckets = Array.from({ length: n }, () => []);
  for (const k of [...byKey.keys()].sort()) buckets[bucketOf(k, n)].push(k);
  const bucketBufs = buckets.map((ks) => piece(() => { put(ks.length); for (const k of ks) { text(k); list(byKey.get(k)); } }));
  const restBuf = piece(() => { list(rest); put(all.length); let last = 0; for (const [i, t, h] of all) { put(i - last); last = i; put(t); put(h); } });
  return {
    names: Buffer.concat(nameBufs),
    sums: Buffer.concat([...bucketBufs, restBuf]),
    split: { names: "kinds.names.bin", sums: "kinds.sums.bin", every: EVERY, version: VERSION, firsts: nameFirsts(kinds), nameLengths: nameBufs.map((b) => b.length), bucketLengths: bucketBufs.map((b) => b.length), restLength: restBuf.length },
  };
}
