import { deflateRawSync } from "node:zlib";
import { normalize, NORMALIZATION } from "./normalize.js";
import { MAGIC, VERSION, HEADER_BYTES, SHARD, EXACT, SUMMARY, Writer, shared } from "./format.js";

const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });

/**
 * Build an index file.
 *
 * @param {Iterable<{key: string, score: number, data: string|Uint8Array}>} rows
 *   key: the text to find the row by (normalized here). score: a
 *   non-negative integer; higher ranks first. data: returned as is.
 * @param {object} [opts]
 * @param {object} [opts.meta]  JSON stored in the file, returned by the reader.
 * @param {number} [opts.shardBytes=32768]  Split a prefix's rows by the next
 *   character while they compress to more than this.
 * @param {number} [opts.summaryBytes=65536]  A prefix whose rows take more
 *   than this gets a summary: its best rows, read in their place.
 * @param {number} [opts.k=1000]  Rows in a summary.
 * @param {number} [opts.exactBytes=16384]  The rows whose key is exactly a
 *   split prefix (the query "jasper alberta" runs past "jasper") sit next to
 *   the table of contents, read on open, while they compress to this or
 *   less; past it, in shards of their own, read with each search that needs
 *   them.
 * @param {(data: string) => string} [opts.keyOf]  Where a row's key can be
 *   worked out from its data, this does it (normalizing is done after), and
 *   rows it gets right store no key. The reader needs the same function.
 * @returns {Uint8Array}
 */
export function build(rows, { meta = {}, shardBytes = 32768, summaryBytes = 65536, k = 1000, exactBytes = 16384, keyOf } = {}) {
  const recs = [];
  let dropped = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.score) || row.score < 0) throw new Error(`prefixshards: score must be a non-negative integer: ${row.score}`);
    const data = typeof row.data === "string" ? row.data : text.decode(row.data);
    if (data.includes("\n")) throw new Error(`prefixshards: data can't hold a line break: ${JSON.stringify(data.slice(0, 80))}`);
    const key = normalize(row.key);
    // A key with no letters or digits ("-") would match every query.
    if (!key) {
      dropped++;
      continue;
    }
    // A row is one line: its key (left out when keyOf gives it), score and data.
    const derived = keyOf && normalize(keyOf(data)) === key;
    const line = `${derived ? "" : key}\t${row.score}\t${data}`;
    recs.push({ key, score: row.score, line, i: recs.length });
  }
  // Every prefix's rows are a contiguous run in key order.
  recs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i));
  const byRank = (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i);

  const entries = []; // the table of contents, in key order
  const summaries = []; // deflated blobs
  const seen = new Map(); // a summary's rows -> its blob, so a chain of prefixes with the same best rows shares one

  // Files rows recs[lo, hi), whose keys all start with prefix; returns their size.
  function node(lo, hi, prefix) {
    let mid = lo; // keys equal to the prefix sort first
    while (mid < hi && recs[mid].key.length === prefix.length) mid++;
    let raw = 0;
    for (let j = lo; j < hi; j++) raw += recs[j].line.length + 1;
    // Compressing a run far too big to fit is wasted work.
    if (mid === hi || raw <= shardBytes * 12) {
      const blob = encode(recs.slice(lo, hi));
      if (mid === hi || blob.length <= shardBytes) {
        entries.push({ kind: SHARD, prefix, blob });
        return blob.length;
      }
    }
    // Rows equal to the prefix are kept apart, read with the summary.
    const summary = { kind: SUMMARY, prefix };
    entries.push(summary);
    let size = 0;
    if (mid > lo) {
      const blob = encode(recs.slice(lo, mid));
      entries.push({ kind: EXACT, prefix, blob, rows: recs.slice(lo, mid) });
      size += blob.length;
    }
    for (let j = mid; j < hi; ) {
      const next = prefix + String.fromCodePoint(recs[j].key.codePointAt(prefix.length));
      let end = j;
      while (end < hi && recs[end].key.startsWith(next)) end++;
      size += node(j, end, next);
      j = end;
    }
    if (size <= summaryBytes) {
      entries.splice(entries.indexOf(summary), 1);
    } else {
      summary.rows = hi - mid;
      const best = recs.slice(mid, hi).sort(byRank).slice(0, k);
      const id = best.map((r) => r.i).join(",");
      if (!seen.has(id)) {
        seen.set(id, summaries.length);
        summaries.push(encode(best));
      }
      summary.blob = seen.get(id);
    }
    return size;
  }
  node(0, recs.length, "");

  // All the exact rows in one blob, if it's small enough.
  const exact = entries.filter((e) => e.kind === EXACT);
  let exactBlob = encode(exact.flatMap((e) => e.rows));
  if (!exact.length || exactBlob.length > exactBytes) exactBlob = new Uint8Array(0);
  else entries.splice(0, entries.length, ...entries.filter((e) => e.kind !== EXACT));

  const toc = new Writer();
  toc.uint(summaries.length);
  for (const s of summaries) toc.uint(s.length);
  toc.uint(entries.length);
  let last = "";
  for (const e of entries) {
    const n = shared(last, e.prefix);
    toc.uint(e.kind);
    toc.uint(n);
    toc.bytes(utf8.encode(e.prefix.slice(n)));
    if (e.kind === SUMMARY) {
      toc.uint(e.blob);
      toc.uint(e.rows);
    } else {
      toc.uint(e.blob.length);
    }
    last = e.prefix;
  }
  const contents = deflateRawSync(toc.done(), { level: 9 });
  const shards = entries.filter((e) => e.kind !== SUMMARY);
  const metaBytes = utf8.encode(JSON.stringify({ normalization: NORMALIZATION, records: recs.length, dropped, shards: shards.length, summaries: summaries.length, k, keyOf: Boolean(keyOf), meta }));

  let size = HEADER_BYTES + metaBytes.length + contents.length + exactBlob.length;
  for (const s of summaries) size += s.length;
  for (const e of shards) size += e.blob.length;
  const out = new Uint8Array(size);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, metaBytes.length, true);
  view.setUint32(12, contents.length, true);
  view.setUint32(16, exactBlob.length, true);
  let at = HEADER_BYTES;
  for (const part of [metaBytes, contents, exactBlob, ...summaries, ...shards.map((e) => e.blob)]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// Rows in the order given, one line each.
function encode(list) {
  return deflateRawSync(utf8.encode(list.map((r) => r.line).join("\n")), { level: 9 });
}
