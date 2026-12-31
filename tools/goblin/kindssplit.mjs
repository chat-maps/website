// The by-kind copy's pieces, split (#1512): what a query with a tag needs of them, apart
// (tools/goblin/kindspieces.mjs writes it; tools/sql-rs kinds.rs reads it). A query with one
// tag needs only its kind's name, to know which kinds it is; one with more, only those
// tags' keys of the top refs' summaries.
//   kinds.names.bin: the kinds' names, in order, EVERY a piece, newline-joined; packed. (Which
//   piece a name is in: the root's top refs' first and last names, `ends`, and their places
//   among the names, say about where.)
//   kinds.sums.bin: the keys of the summaries in buckets, by their hash (bucketOf), a piece
//   each: for each of its keys, what each top ref has of it (from its own entries or its
//   group's); then a piece of what each has of the rest (the summary's entries for any key
//   it doesn't name). Unsigned LEB128 varints: a bucket's piece, how many keys, each (its
//   length in bytes, and it, then its list); the rest's, its list. A list: how many values,
//   each (its length in bytes, and it), then how many refs, each (its place from the one
//   before's, how many values, and each: 0 for some value it doesn't name, else the value's
//   place, from 1). Packed.
// The root (js/goblin/kindsroot.js) says each piece's length.
import { packSync } from "./pack.mjs";

export const EVERY = 512;

/** A key's bucket of n: its FNV-1a hash, of its UTF-8, mod n. (tools/sql-rs kinds.rs bucket_of.) */
export function bucketOf(key, n) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(key)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h % n;
}

/** kinds (their names, in order) and each top ref's summary -> { names, sums } (their files'
 *  bytes) and split (what the root says of them). */
export function splitOf(kinds, summaries) {
  const nameBufs = [];
  for (let i = 0; i < kinds.length; i += EVERY) nameBufs.push(packSync(kinds.slice(i, i + EVERY).join("\n")));
  // (A summary: [types, themes, { key: entries }, [[keys, entries]…], entries of the rest];
  // an entry's first, its value: a string, null for none, else some value not named.)
  const values = (es) => (es || []).map((e) => e[0]).filter((v) => v !== null);
  const byKey = new Map(), rest = [];
  summaries.forEach((s, i) => {
    if (!Array.isArray(s) || !s[2] || !Array.isArray(s[3])) return;
    const add = (k, es) => { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push([i, values(es)]); };
    for (const [k, es] of Object.entries(s[2])) add(k, es);
    for (const [ks, es] of s[3]) for (const k of ks) add(k, es);
    if (s[4]) rest.push([i, values(s[4])]);
  });
  const out = [], put = (n) => { for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) | 128); out.push(n); };
  const text = (v) => { const b = new TextEncoder().encode(v); put(b.length); for (const x of b) out.push(x); };
  const list = (l) => {
    const strings = [...new Set(l.flatMap(([, v]) => v.filter((x) => typeof x === "string")))].sort();
    const place = new Map(strings.map((v, k) => [v, k + 1]));
    put(strings.length);
    strings.forEach(text);
    put(l.length);
    let last = 0;
    for (const [i, v] of l) { put(i - last); last = i; put(v.length); for (const x of v) put(place.get(x) ?? 0); }
  };
  const piece = (write) => { out.length = 0; write(); return packSync(Uint8Array.from(out)); };
  const n = Math.max(1, byKey.size), buckets = Array.from({ length: n }, () => []);
  for (const k of [...byKey.keys()].sort()) buckets[bucketOf(k, n)].push(k);
  const bucketBufs = buckets.map((ks) => piece(() => { put(ks.length); for (const k of ks) { text(k); list(byKey.get(k)); } }));
  const restBuf = piece(() => list(rest));
  return {
    names: Buffer.concat(nameBufs),
    sums: Buffer.concat([...bucketBufs, restBuf]),
    split: { names: "kinds.names.bin", sums: "kinds.sums.bin", every: EVERY, nameLengths: nameBufs.map((b) => b.length), bucketLengths: bucketBufs.map((b) => b.length), restLength: restBuf.length },
  };
}
