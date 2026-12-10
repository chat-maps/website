import { deflateRawSync } from "node:zlib";
import { normalize, NORMALIZATION } from "./normalize.js";
import { MAGIC, VERSION, HEADER_BYTES, BLOCK_PREFIX_BYTES, FLAG_LEAF, FLAG_EXACT, writeU48 } from "./format.js";

const utf8 = new TextEncoder();

/**
 * Build an index file.
 *
 * @param {Iterable<{key: string, score: number, data: string|Uint8Array}>} rows
 *   key: the text to find the row by (normalized here). score: a
 *   non-negative integer; higher ranks first. data: returned as is.
 * @param {object} [opts]
 * @param {object} [opts.meta]  JSON stored in the file, returned by the reader.
 * @param {number} [opts.blockBytes=16384]  Split a prefix into longer ones
 *   while its block is bigger than this.
 * @param {number} [opts.keep=50]  How many of a split prefix's best rows its
 *   own block keeps, besides those whose key is exactly the prefix.
 * @returns {Uint8Array}
 */
export function build(rows, { meta = {}, blockBytes = 16384, keep = 50 } = {}) {
  const recs = [];
  for (const row of rows) {
    if (!Number.isSafeInteger(row.score) || row.score < 0) throw new Error(`rangetrie: score must be a non-negative integer: ${row.score}`);
    const data = typeof row.data === "string" ? utf8.encode(row.data) : row.data;
    recs.push({ key: normalize(row.key), score: row.score, data, i: recs.length });
  }
  // Every prefix's rows are a contiguous run in key order.
  recs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i));
  const byRank = (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i);

  let blocks = 0;
  let depth = 0;
  // One block for the rows recs[lo, hi), whose keys all start with prefix.
  function node(lo, hi, prefix, level) {
    blocks++;
    depth = Math.max(depth, level);
    let mid = lo; // keys equal to the prefix sort first
    while (mid < hi && recs[mid].key.length === prefix.length) mid++;
    let raw = 0;
    for (let k = lo; k < hi; k++) raw += recs[k].key.length * 3 - prefix.length + recs[k].data.length + 8;
    // Compressing a run far too big to fit is wasted work.
    if (mid === hi || raw <= blockBytes * 12) {
      const leaf = block(prefix, recs.slice(lo, hi).sort(byRank), [], true);
      if (mid === hi || leaf.length <= blockBytes) return { bytes: leaf, children: [] };
    }
    const children = [];
    for (let k = mid; k < hi; ) {
      const first = prefix + String.fromCodePoint(recs[k].key.codePointAt(prefix.length));
      let end = k;
      while (end < hi && recs[end].key.startsWith(first)) end++;
      // Path compression: the child's prefix runs on as far as all its keys
      // agree, so a long shared stretch is one step, not one per character.
      const next = commonPrefix(recs[k].key, recs[end - 1].key);
      children.push({ label: next.slice(prefix.length), rows: end - k, ...node(k, end, next, level + 1) });
      k = end;
    }
    children.sort((a, b) => b.rows - a.rows); // stable: ties stay in key order
    const best = recs.slice(mid, hi).sort(byRank).slice(0, keep);
    const own = recs.slice(lo, mid).concat(best).sort(byRank);
    return { bytes: block(prefix, own, children, false), children, exact: mid > lo };
  }

  const root = node(0, recs.length, "", 0);

  // Breadth first, so a block's children are contiguous and the top of the
  // tree sits right after the header. Offsets from the root's for now: the
  // directory, which comes before the blocks, holds them.
  const order = [];
  let offset = 0;
  root.label = "";
  for (let q = [root], n; (n = q.shift()); ) {
    n.offset = offset;
    offset += n.bytes.length;
    order.push(n);
    for (const c of n.children) { c.parent = n; q.push(c); }
  }

  // The directory: every block with children (a few percent of them), so a
  // reader goes straight to the deepest one a query passes through rather
  // than reading the blocks above it one after another.
  const inner = order.filter((n) => n.children.length);
  inner.forEach((n, i) => { n.dirIndex = i; });
  const w = new Writer();
  w.uint(inner.length);
  for (const n of inner) {
    w.uint(n === root ? 0 : n.parent.dirIndex);
    w.bytes(utf8.encode(n.label));
    w.uint(n.offset);
    w.uint(n.bytes.length);
    w.uint(n.exact ? FLAG_EXACT : 0);
  }
  const dirBytes = deflateRawSync(w.done(), { level: 9 });
  const metaBytes = utf8.encode(JSON.stringify({ normalization: NORMALIZATION, records: recs.length, blocks, depth, directory: dirBytes.length, meta }));
  const base = HEADER_BYTES + metaBytes.length + dirBytes.length;
  for (const n of order) n.offset += base;
  offset += base;

  const out = new Uint8Array(offset);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, metaBytes.length, true);
  view.setBigUint64(12, BigInt(root.offset), true);
  view.setUint32(20, root.bytes.length, true);
  out.set(metaBytes, HEADER_BYTES);
  out.set(dirBytes, HEADER_BYTES + metaBytes.length);
  for (const n of order) {
    if (n.children.length) writeU48(n.bytes, 1, n.children[0].offset);
    out.set(n.bytes, n.offset);
  }
  return out;
}

// The longest common prefix of two keys, never ending inside a surrogate pair.
// Keys are sorted, so that of a run's first and last key is the run's.
function commonPrefix(a, b) {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  const c = a.charCodeAt(n - 1);
  if (n < a.length && n < b.length && c >= 0xd800 && c <= 0xdbff) n--;
  return a.slice(0, n);
}

// flags, first child's offset (filled in at layout), then deflated: the
// child table (each child's label: the characters it adds to the prefix) and
// the records, each record's key without the prefix.
function block(prefix, records, children, leaf) {
  const w = new Writer();
  w.uint(children.length);
  for (const c of children) {
    w.bytes(utf8.encode(c.label));
    w.uint(c.bytes.length);
  }
  w.uint(records.length);
  for (const r of records) {
    w.bytes(utf8.encode(r.key.slice(prefix.length)));
    w.uint(r.score);
    w.bytes(r.data);
  }
  const body = deflateRawSync(w.done(), { level: 9 });
  const out = new Uint8Array(BLOCK_PREFIX_BYTES + body.length);
  out[0] = leaf ? FLAG_LEAF : 0;
  out.set(body, BLOCK_PREFIX_BYTES);
  return out;
}

class Writer {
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
