// SPDX-License-Identifier: AGPL-3.0-only
// tags.bin (#730, goblin-rs tagindex.rs): every key and value of the by-kind copy's
// records, and the copy's blocks that have them, so a tag's features are found anywhere
// with neither a kind nor a box (js/goblin/index.js tagged).
// Its root, then the blocks' pages, then each key's section, each piece gzipped:
//   root: version, hash (1: murmur3, seed 0), F, the count of blocks, PAGE, each page's
//   length; the count of keys, then each key's name (its UTF-8's length, then it), its
//   records, its records the copy doesn't hold (0: it has them all, #789), its values, its bits, and its pieces' lengths: blocks, table (0: one chunk),
//   values (the table and the chunks). A key's section: after the one before.
//   page: PAGE blocks, each: its start in the pack (its gap from the end of the one
//   before; the first's from 0), its length, its huge shapes' JSON's length (0: none), it.
//   a key's blocks: their count, then each's gap from the one before and its records.
//   table: the count of chunks, then each's first hash (its gap from the one before's)
//   and its length.
//   chunk: its hashes, in order, each its gap from the one before (the first's from 0),
//   then its blocks as a key's are.
// A value's hash: murmur3's 32 bits of its UTF-8, its top `bits`. Values with the same
// hash share a list: one that isn't in the data may match (about 2^-F), and its blocks
// are read for nothing (their rows are tested after).
// Every number a varint (7 bits a byte, low first; the top bit: more).
// In parts (#743): tags.N.bin, their starts in index.json's "parts", each piece in one
// part; the offsets above are in the parts as one. (Version 2, root and files: the one read.)

const utf8 = new TextEncoder(), text = new TextDecoder();

/** murmur3's x86 32-bit hash of bytes. */
export function murmur3(bytes, seed = 0) {
  const c1 = 0xcc9e2d51, c2 = 0x1b873593, n = bytes.length, whole = n & ~3;
  let h = seed >>> 0, k;
  for (let i = 0; i < whole; i += 4) {
    k = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    k = Math.imul(k, c1); k = (k << 15) | (k >>> 17); k = Math.imul(k, c2);
    h ^= k; h = (h << 13) | (h >>> 19); h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  k = 0;
  switch (n & 3) {
    case 3: k ^= bytes[whole + 2] << 16; // falls through
    case 2: k ^= bytes[whole + 1] << 8; // falls through
    case 1: k ^= bytes[whole]; k = Math.imul(k, c1); k = (k << 15) | (k >>> 17); k = Math.imul(k, c2); h ^= k;
  }
  h ^= n;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A value's hash at a key's length. */
export const hashOf = (value, bits) => murmur3(utf8.encode(String(value))) >>> (32 - bits);

// A reader of varints (and bytes) from a Uint8Array.
function reader(bytes) {
  let at = 0;
  return {
    get done() { return at >= bytes.length; },
    num() {
      let v = 0, scale = 1, b;
      do { b = bytes[at++]; v += (b & 127) * scale; scale *= 128; } while (b >= 128);
      return v;
    },
    bytes(n) { const s = bytes.subarray(at, at + n); at += n; return s; },
  };
}

/** The root's bytes (gunzipped), its length in the file -> { blocks, page, pages: [{ at,
 *  length }], keys: Map name -> { records, outside, values, bits, blocks: { at, length }, table, values } }. */
export function decodeTagsRoot(bytes, rootLength) {
  const r = reader(bytes);
  const version = r.num(), hash = r.num(), f = r.num(), blocks = r.num(), page = r.num();
  if (version !== 2 || hash !== 1) throw new Error(`goblin: tags.bin version ${version}, hash ${hash}: not read`);
  let at = rootLength;
  const pages = [];
  for (let i = 0; i < Math.ceil(blocks / page); i++) { const length = r.num(); pages.push({ at, length }); at += length; }
  const keys = new Map();
  for (let n = r.num(); n > 0; n--) {
    const name = text.decode(r.bytes(r.num()));
    // (Version 2, #789: its records the copy doesn't hold. Version 1: not known, null.)
    const records = r.num(), outside = r.num(), values = r.num(), bits = r.num(), b = r.num(), t = r.num(), v = r.num();
    keys.set(name, { records, outside, values, bits, blocks: { at, length: b }, table: t ? { at: at + b, length: t } : null, chunks: { at: at + b + t, length: v - t } });
    at += b + v;
  }
  return { version, f, blocks, page, pages, keys };
}

/** A page's bytes (gunzipped) -> [{ at, length, big }] (big: kinds.json's list, or []). */
export function decodeTagsPage(bytes) {
  const r = reader(bytes), out = [];
  let end = 0;
  while (!r.done) {
    const at = end + r.num(), length = r.num(), n = r.num();
    out.push({ at, length, big: n ? JSON.parse(text.decode(r.bytes(n))) : [] });
    end = at + length;
  }
  return out;
}

function list(r) {
  const out = [];
  let b = 0;
  for (let n = r.num(); n > 0; n--) { b += r.num(); out.push([b, r.num()]); }
  return out;
}

/** A key's blocks' bytes (gunzipped) -> [[block, records], …]. */
export const decodeTagsList = (bytes) => list(reader(bytes));

/** A table's bytes (gunzipped), where its chunks start -> [{ first, at, length }]. */
export function decodeTagsTable(bytes, at) {
  const r = reader(bytes), out = [];
  let first = 0;
  for (let n = r.num(); n > 0; n--) { first += r.num(); const length = r.num(); out.push({ first, at, length }); at += length; }
  return out;
}

/** The chunk a hash would be in (its place in the table's), or -1. */
export function tagsChunk(table, hash) {
  let lo = 0, hi = table.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (table[mid].first <= hash) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  return at;
}

/** A chunk's bytes (gunzipped), a hash -> its [[block, records], …], or []. */
export function tagsIn(bytes, hash) {
  const r = reader(bytes);
  let h = 0;
  while (!r.done) {
    h += r.num();
    const l = list(r);
    if (h === hash) return l;
    if (h > hash) break;
  }
  return [];
}
