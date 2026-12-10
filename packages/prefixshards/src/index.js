import { normalize, NORMALIZATION } from "./normalize.js";
import { MAGIC, VERSION, HEADER_BYTES, SHARD, EXACT, SUMMARY, Reader } from "./format.js";

export { normalize, NORMALIZATION };

const utf8 = new TextDecoder();
const bytes = new TextEncoder();

/** One row of the index. */
class Record {
  constructor(key, score, text) { this.key = key; this.score = score; this.text = text; }
  /** the data as UTF-8 bytes */
  get data() { return bytes.encode(this.text); }
}

/**
 * Open an index file over HTTP. Only `Range: bytes=a-b` requests are sent, so
 * a cross-origin server needs no preflight. A server that ignores Range and
 * sends the whole file works too: it is downloaded once.
 *
 * @param {string} url  Give each build its own URL: shards read from two
 *   builds would not fit together.
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetch]
 * @param {number} [opts.initialBytes=65536]  The first request; it usually
 *   holds the whole table of contents.
 * @param {(data: string) => string} [opts.keyOf]  The build's keyOf, if it
 *   had one.
 */
export async function open(url, { fetch = globalThis.fetch, initialBytes = 65536, keyOf } = {}) {
  const index = new Index(url, fetch);
  const head = await index.read(0, Math.max(initialBytes, HEADER_BYTES), true);
  if (head.length < HEADER_BYTES || MAGIC.some((b, i) => head[i] !== b)) throw new Error(`prefixshards: ${url} is not an index file`);
  const view = new DataView(head.buffer, head.byteOffset, HEADER_BYTES);
  const version = view.getUint32(4, true);
  if (version !== VERSION) throw new Error(`prefixshards: ${url} is format ${version}; this reader reads ${VERSION}`);
  const metaLength = view.getUint32(8, true);
  const info = JSON.parse(utf8.decode(await index.read(HEADER_BYTES, metaLength)));
  if (info.normalization !== NORMALIZATION) throw new Error(`prefixshards: ${url} uses normalization ${info.normalization}; this reader uses ${NORMALIZATION}`);
  if (info.keyOf && !keyOf) throw new Error(`prefixshards: ${url} was built with keyOf; pass the same function to open`);
  index.keyOf = keyOf;
  index.info = info;
  index.meta = info.meta;
  const contentsAt = HEADER_BYTES + metaLength;
  const contentsLength = view.getUint32(12, true);
  const exactAt = contentsAt + contentsLength;
  const exactLength = view.getUint32(16, true);
  index.contents(await inflate(await index.read(contentsAt, contentsLength)), exactAt + exactLength);
  if (exactLength) {
    for (const r of parseRows(await inflate(await index.read(exactAt, exactLength)), keyOf)) {
      if (!index.exactRows.has(r.key)) index.exactRows.set(r.key, []);
      index.exactRows.get(r.key).push(r);
    }
  }
  return index;
}

class Index {
  constructor(url, fetch) {
    this.url = url;
    // Never called as this.fetch(...): a browser's fetch refuses another `this`.
    this.get = (...args) => fetch(...args);
    this.chunks = []; // {start, bytes} already downloaded
    this.whole = null; // the file, if the server ignored Range
    this.blobs = new Map(); // offset -> Promise of its rows
  }

  contents(raw, at) {
    const r = new Reader(raw);
    const blobs = [];
    for (let n = r.uint(); n > 0; n--) {
      const length = r.uint();
      blobs.push({ offset: at, length });
      at += length;
    }
    this.shards = []; // {prefix, exact, offset, length}, in key order
    this.leaf = new Map(); // prefix -> shard of every key under it
    this.exact = new Map(); // prefix -> shard of the keys equal to it
    this.exactRows = new Map(); // prefix -> the rows equal to it, when they came with the contents
    this.summary = new Map(); // prefix -> {offset, length, rows: how many longer keys it summarizes}
    let prefix = "";
    for (let n = r.uint(); n > 0; n--) {
      const kind = r.uint();
      prefix = prefix.slice(0, r.uint()) + utf8.decode(r.bytes());
      if (kind === SUMMARY) {
        this.summary.set(prefix, { ...blobs[r.uint()], rows: r.uint() });
        continue;
      }
      const shard = { prefix, exact: kind === EXACT, offset: at, length: r.uint() };
      at += shard.length;
      this.shards.push(shard);
      (kind === SHARD ? this.leaf : this.exact).set(prefix, shard);
    }
  }

  /**
   * Find rows by the start of their key.
   * @param {string} text  normalized here
   * @returns {Promise<{query: string, complete: boolean, records: Record[]}>}
   *   records, best first: those whose key starts with the query, and those
   *   whose key the query starts with ("jasper alberta" finds "Jasper").
   *   When complete is false, only the best of the first kind are there.
   */
  async lookup(text) {
    const query = normalize(text);
    const reads = []; // Promises of row lists
    let complete = true;
    let prefix = "";
    for (const ch of [...query, ""]) {
      if (prefix === query) {
        const s = this.summary.get(query);
        if (this.leaf.has(query)) {
          reads.push(this.rows([this.leaf.get(query)]));
        } else if (s) {
          // The summary has longer keys only; those equal to the query are kept apart.
          reads.push(this.rows([s]));
          reads.push(this.equal(query));
          complete = s.rows <= this.info.k;
        } else {
          reads.push(this.rows(this.under(query)));
          // Rows equal to the query or a longer split prefix came with the contents.
          for (const [key, rows] of this.exactRows) if (key.startsWith(query)) reads.push(rows);
        }
        break;
      }
      const leaf = this.leaf.get(prefix);
      if (leaf) { // the last shard on the way: everything left is in it
        reads.push(this.rows([leaf]));
        break;
      }
      reads.push(this.equal(prefix));
      prefix += ch;
    }
    const found = [];
    for (const rows of await Promise.all(reads)) {
      for (const r of rows) if (r.key.startsWith(query) || query.startsWith(r.key)) found.push(new Record(r.key, r.score, r.text));
    }
    found.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { query, complete, records: found };
  }

  // The rows whose key is exactly prefix, kept apart from its longer keys.
  async equal(prefix) {
    if (this.exactRows.has(prefix)) return this.exactRows.get(prefix);
    return this.exact.has(prefix) ? this.rows([this.exact.get(prefix)]) : [];
  }

  // The shards of every key that starts with prefix: a run in the file.
  under(prefix) {
    let lo = 0;
    let hi = this.shards.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.shards[mid].prefix < prefix) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < this.shards.length && this.shards[end].prefix.startsWith(prefix)) end++;
    return this.shards.slice(lo, end);
  }

  // The rows of blobs that sit back to back in the file, read together.
  async rows(blobs) {
    const missing = blobs.filter((b) => !this.blobs.has(b.offset));
    if (missing.length) {
      const start = missing[0].offset;
      const last = missing[missing.length - 1];
      const got = this.read(start, last.offset + last.length - start);
      for (const b of missing) {
        const p = got.then((all) => inflate(all.subarray(b.offset - start, b.offset - start + b.length))).then((raw) => parseRows(raw, this.keyOf));
        p.catch(() => this.blobs.delete(b.offset));
        this.blobs.set(b.offset, p);
      }
    }
    return (await Promise.all(blobs.map((b) => this.blobs.get(b.offset)))).flat();
  }

  async read(offset, length, short = false) {
    const end = offset + length;
    const have = () => {
      if (this.whole) return this.whole.subarray(offset, end);
      for (const c of this.chunks) if (c.start <= offset && end <= c.start + c.bytes.length) return c.bytes.subarray(offset - c.start, end - c.start);
    };
    let bytes = have();
    if (bytes) return bytes;
    const res = await this.get(this.url, { headers: { Range: `bytes=${offset}-${end - 1}` } });
    if (!res.ok) throw new Error(`prefixshards: HTTP ${res.status} for ${this.url}`);
    const body = new Uint8Array(await res.arrayBuffer());
    if (res.status === 206) {
      const start = Number(/^bytes (\d+)-/.exec(res.headers.get("content-range") ?? "")?.[1] ?? offset);
      this.chunks.push({ start, bytes: body });
    } else {
      this.whole = body;
    }
    bytes = have();
    // The first read may ask for more than the file holds.
    if (!bytes && short) return body;
    if (!bytes) throw new Error(`prefixshards: short read at ${offset} from ${this.url}`);
    return bytes;
  }
}

async function inflate(bytes) {
  const stream = new Response(bytes.slice()).body.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function parseRows(raw, keyOf) {
  const rows = [];
  for (const line of utf8.decode(raw).split("\n")) {
    const a = line.indexOf("\t");
    const b = line.indexOf("\t", a + 1);
    const text = line.slice(b + 1);
    rows.push({ key: line.slice(0, a) || normalize(keyOf(text)), score: Number(line.slice(a + 1, b)), text });
  }
  return rows;
}
