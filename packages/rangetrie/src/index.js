import { normalize, NORMALIZATION } from "./normalize.js";
import { MAGIC, READS, HEADER_BYTES, BLOCK_PREFIX_BYTES, FLAG_LEAF, FLAG_EXACT, readU48 } from "./format.js";

export { normalize, NORMALIZATION };

const utf8 = new TextDecoder();

/** One row of the index. */
class Record {
  constructor(key, score, data) { this.key = key; this.score = score; this.data = data; }
  /** data as UTF-8 text */
  get text() { return utf8.decode(this.data); }
}

/**
 * Open an index file over HTTP. Only `Range: bytes=a-b` requests are sent, so
 * a cross-origin server needs no preflight. A server that ignores Range and
 * sends the whole file works too: it is downloaded once.
 *
 * @param {string} url  Give each build its own URL: blocks read from two
 *   builds would not fit together.
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetch]
 * @param {number} [opts.initialBytes=65536]  The first request; it usually
 *   covers the top of the tree too.
 */
export async function open(url, { fetch = globalThis.fetch, initialBytes = 65536 } = {}) {
  const index = new Index(url, fetch);
  const head = await index.read(0, Math.max(initialBytes, HEADER_BYTES), true);
  if (head.length < HEADER_BYTES || MAGIC.some((b, i) => head[i] !== b)) throw new Error(`rangetrie: ${url} is not an index file`);
  const view = new DataView(head.buffer, head.byteOffset, HEADER_BYTES);
  const version = view.getUint32(4, true);
  if (!READS.includes(version)) throw new Error(`rangetrie: ${url} is format ${version}; this reader reads ${READS.join(" and ")}`);
  const metaLength = view.getUint32(8, true);
  const info = JSON.parse(utf8.decode(await index.read(HEADER_BYTES, metaLength)));
  if (info.normalization !== NORMALIZATION) throw new Error(`rangetrie: ${url} uses normalization ${info.normalization}; this reader uses ${NORMALIZATION}`);
  index.info = info;
  index.meta = info.meta;
  const rootOffset = Number(view.getBigUint64(12, true));
  index.root = await index.block(rootOffset, view.getUint32(20, true));
  if (version >= 3) index.dir = await parseDirectory(await index.read(HEADER_BYTES + metaLength, info.directory), rootOffset);
  return index;
}

class Index {
  constructor(url, fetch) {
    this.url = url;
    // Never called as this.fetch(...): a browser's fetch refuses another `this`.
    this.get = (...args) => fetch(...args);
    this.chunks = []; // {start, bytes} already downloaded
    this.whole = null; // the file, if the server ignored Range
    this.blocks = new Map(); // offset -> Promise of a parsed block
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
    const found = [];
    let block = this.root;
    let prefix = "";
    // From the directory, the deepest block with children that the query
    // passes through: read at once, not after each block above it.
    let entry = null;
    for (let n = query.length; this.dir && n > 0 && !entry; n--) entry = this.dir.get(query.slice(0, n));
    if (entry) {
      // Rows whose key is exactly a passed block's prefix are only in that
      // block ("jasper alberta" finds "Jasper"): read those blocks alongside.
      const above = [];
      for (let e = entry.parent; e; e = e.parent) if (e.exact) above.push(e);
      const [deepest, ...others] = await Promise.all([entry, ...above].map((e) => (e.parent ? this.block(e.offset, e.length) : this.root)));
      others.forEach((b, i) => { for (const r of b.records) if (r.suffix === "") found.push(new Record(above[i].prefix, r.score, r.data)); });
      block = deepest;
      prefix = entry.prefix;
    }
    let cut = false; // stopped because no key continues the query
    while (prefix.length < query.length) {
      const child = block.children.get(query.codePointAt(prefix.length));
      const rest = query.slice(prefix.length);
      // Every key under the child starts with prefix + its label: follow it if
      // the query runs through the label or ends inside it.
      if (!child || !(rest.startsWith(child.label) || child.label.startsWith(rest))) {
        cut = true;
        break;
      }
      // Rows whose key is exactly this prefix are only here.
      for (const r of block.records) if (r.suffix === "") found.push(new Record(prefix, r.score, r.data));
      block = await this.block(child.offset, child.length);
      prefix += child.label;
    }
    for (const r of block.records) {
      const key = prefix + r.suffix;
      if (key.startsWith(query) || query.startsWith(key)) found.push(new Record(key, r.score, r.data));
    }
    found.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // When no key continues the query, nothing is left out.
    return { query, complete: block.leaf || cut, records: found };
  }

  block(offset, length) {
    let p = this.blocks.get(offset);
    if (!p) {
      p = this.read(offset, length).then(parseBlock);
      p.catch(() => this.blocks.delete(offset));
      this.blocks.set(offset, p);
    }
    return p;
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
    if (!res.ok) throw new Error(`rangetrie: HTTP ${res.status} for ${this.url}`);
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
    if (!bytes) throw new Error(`rangetrie: short read at ${offset} from ${this.url}`);
    return bytes;
  }
}

const inflate = async (bytes) => new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());

// The directory: each block with children, by its prefix, with its parent.
async function parseDirectory(raw, base) {
  const r = new Reader(await inflate(raw));
  const entries = [];
  const byPrefix = new Map();
  for (let n = r.uint(), i = 0; i < n; i++) {
    const parent = r.uint();
    const label = utf8.decode(r.bytes());
    const e = { parent: i ? entries[parent] : null, offset: base + r.uint(), length: r.uint(), exact: (r.uint() & FLAG_EXACT) !== 0 };
    e.prefix = (e.parent?.prefix ?? "") + label;
    entries.push(e);
    byPrefix.set(e.prefix, e);
  }
  return byPrefix;
}

async function parseBlock(raw) {
  const leaf = (raw[0] & FLAG_LEAF) !== 0;
  let childOffset = readU48(raw, 1);
  const stream = new Response(raw.slice(BLOCK_PREFIX_BYTES)).body.pipeThrough(new DecompressionStream("deflate-raw"));
  const r = new Reader(new Uint8Array(await new Response(stream).arrayBuffer()));
  const children = new Map();
  for (let n = r.uint(); n > 0; n--) {
    const label = utf8.decode(r.bytes());
    const length = r.uint();
    children.set(label.codePointAt(0), { label, offset: childOffset, length });
    childOffset += length;
  }
  const records = [];
  for (let n = r.uint(); n > 0; n--) {
    const suffix = utf8.decode(r.bytes());
    const score = r.uint();
    records.push({ suffix, score, data: r.bytes() });
  }
  return { leaf, children, records };
}

class Reader {
  constructor(buf) { this.buf = buf; this.at = 0; }
  uint() {
    let v = 0;
    for (let scale = 1; ; scale *= 0x80) {
      const b = this.buf[this.at++];
      if (b === undefined) throw new Error("rangetrie: corrupt block");
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
    }
  }
  bytes() {
    const n = this.uint();
    if (this.at + n > this.buf.length) throw new Error("rangetrie: corrupt block");
    return this.buf.subarray(this.at, (this.at += n));
  }
}
