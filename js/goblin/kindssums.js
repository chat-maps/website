// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy's summaries, split by key (tools/goblin-rs kindspieces.rs, #1512; version 2,
// #1549): which bucket a key is in, and a bucket's piece or the rest's, read.

/** A key's bucket of n: its FNV-1a hash, of its UTF-8, mod n. (tools/sql-rs kinds.rs bucket_of.) */
export function bucketOf(key, n) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(key)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h % Math.max(1, n);
}

/** A piece's bytes, unpacked (version 2) -> a bucket's Map(key -> Map(top ref's place ->
 *  entries)), or the rest's { entries: Map(place -> entries), all: Map(place -> [types,
 *  themes]) }. An entry as a summary has it: [value (a string; null, none; true, some value
 *  not named), types, themes(, types if not, themes if not)]. */
export function readSums(bytes, rest) {
  let at = 0;
  const get = () => {
    let n = 0, m = 1, b;
    do { b = bytes[at++]; if (b === undefined) throw new Error("kinds sums: cut short"); n += (b & 127) * m; m *= 128; } while (b & 128);
    return n;
  };
  const dec = new TextDecoder();
  const text = () => { const n = get(); const s = dec.decode(bytes.subarray(at, at + n)); at += n; return s; };
  const list = () => {
    const strings = [];
    for (let k = get(); k > 0; k--) strings.push(text());
    const out = new Map();
    let place = 0;
    for (let k = get(); k > 0; k--) {
      place += get();
      const es = [];
      for (let j = get(); j > 0; j--) {
        const c = get(), e = [c === 0 ? null : c === 1 ? true : strings[c - 2], get(), get()];
        const f = get();
        const a = f & 1 ? get() : undefined;
        if (f & 2) e.push(a, get());
        else if (f & 1) e.push(a);
        es.push(e);
      }
      out.set(place, es);
    }
    return out;
  };
  if (rest) {
    const entries = list(), all = new Map();
    let place = 0;
    for (let k = get(); k > 0; k--) { place += get(); all.set(place, [get(), get()]); }
    return { entries, all };
  }
  const out = new Map();
  for (let k = get(); k > 0; k--) { const key = text(); out.set(key, list()); }
  return out;
}
