// The file, in order:
//
//   header (20 bytes)  "PSHD", format version, meta length, contents length,
//                      exact rows' length (each a little-endian u32)
//   meta               JSON: normalization, counts, the caller's meta
//   contents           raw DEFLATE of the table of contents (below)
//   exact rows         raw DEFLATE of rows: those whose key is exactly a split
//                      prefix, in key order (empty when they're in shards)
//   summaries          each raw DEFLATE of rows
//   shards             each raw DEFLATE of rows
//
// Table of contents: the summary blobs' lengths, then one entry per shard and
// one per summarized prefix, in key order. A prefix is written as the number
// of UTF-16 units it shares with the entry before it, then the rest. Offsets
// are not stored: each blob starts where the one before it ends.
//
// A shard holds every row whose key starts with its prefix, or, when it is
// "exact" (only when the exact rows are too many to sit by the contents),
// every row whose key is exactly its prefix (that prefix's longer keys are in
// shards further on), sorted by key. A summary holds the best
// rows under its prefix, best first. Either is text, a row a line:
//
//   key \t score \t data
//
// with the key left empty where the build's keyOf(data) gives it. Keys are
// letters and digits, never empty.
export const MAGIC = [0x50, 0x53, 0x48, 0x44]; // "PSHD"
export const VERSION = 1;
export const HEADER_BYTES = 20;
export const SHARD = 0;
export const EXACT = 1;
export const SUMMARY = 2;

export class Writer {
  constructor() { this.buf = new Uint8Array(1024); this.n = 0; }
  room(k) {
    if (this.n + k <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    b.set(this.buf.subarray(0, this.n));
    this.buf = b;
  }
  uint(v) { // unsigned LEB128
    this.room(8);
    while (v >= 0x80) { this.buf[this.n++] = (v % 0x80) | 0x80; v = Math.floor(v / 0x80); }
    this.buf[this.n++] = v;
  }
  bytes(b) { this.uint(b.length); this.room(b.length); this.buf.set(b, this.n); this.n += b.length; }
  done() { return this.buf.subarray(0, this.n); }
}

export class Reader {
  constructor(buf) { this.buf = buf; this.at = 0; }
  uint() {
    let v = 0;
    for (let scale = 1; ; scale *= 0x80) {
      const b = this.buf[this.at++];
      if (b === undefined) throw new Error("prefixshards: corrupt file");
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
    }
  }
  bytes() {
    const n = this.uint();
    if (this.at + n > this.buf.length) throw new Error("prefixshards: corrupt file");
    return this.buf.subarray(this.at, (this.at += n));
  }
}

/** How many UTF-16 units a and b share at the start, never splitting a pair. */
export function shared(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  const c = a.charCodeAt(n - 1);
  if (n > 0 && c >= 0xd800 && c <= 0xdbff) n--;
  return n;
}
