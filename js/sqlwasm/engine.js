// SPDX-License-Identifier: AGPL-3.0-only
// The SQL engine in Rust (tools/sql-rs, src/web.rs), as WASM: a query in, its rows out. It asks
// for the files' bytes it needs as it runs, and waits for them: read is a call that returns.

const OUT = "too much to hold: this query ran out of memory partway. Ask about a smaller area, or add a tag (tags ->> 'amenity' = 'cafe')";
const enc = new TextEncoder(), dec = new TextDecoder();

/** The engine, of its module: { query }. read(wants): the bytes of each [file, at, n (null: all
 *  of it)], in order, as Uint8Arrays; what it throws is the query's error. build: its name,
 *  for the table meta. latest: latest.json's (js/shared/latest.js), to read its layers too, as
 *  latest/NAME.layer. read.any(batches), if it has it: those, each [its number, wants], begun; and one
 *  that's done, of all begun: { n, got }. (Else each is read as it's waited for.)
 *  read.apart: a layer's part after the one before, for a test. */
export function openEngine(module, read, build = null, latest = null) {
  let x;
  const begun = [];
  const any = read.any || ((batches) => { begun.push(...batches); const [n, wants] = begun.shift(); return { n, got: read(wants) }; });
  const heap = () => new Uint8Array(x.memory.buffer);
  // (A buffer of its own, after 4 bytes of its length: alloc's. Taken by who it's given to.)
  const give = (n, fill) => { const p = x.alloc(n) >>> 0; fill(heap().subarray(p + 4, p + 4 + n)); return p; };
  function answer(ptr, len) {
    let got, n = null;
    try {
      const asked = JSON.parse(dec.decode(heap().subarray(ptr, ptr + len)));
      if (asked.any) ({ n, got } = any(asked.any));
      else got = read(asked);
    } catch (e) {
      const said = enc.encode(String(e?.message ?? e));
      return give(1 + said.length, (b) => { b[0] = 0; b.set(said, 1); });
    }
    const from = n === null ? 1 : 5;
    return give(got.reduce((n, g) => n + 4 + g.length, from), (b) => {
      const v = new DataView(b.buffer, b.byteOffset);
      b[0] = 1;
      if (n !== null) v.setUint32(1, n, true);
      let at = from + 4 * got.length;
      got.forEach((g, i) => { v.setUint32(from + 4 * i, g.length, true); b.set(g, at); at += g.length; });
    });
  }
  const start = () => new WebAssembly.Instance(module, { furfle: {
    read: (ptr, len) => answer(ptr >>> 0, len),
    now: () => Date.now(),
    zone: (ms) => -60 * new Date(ms).getTimezoneOffset(),
    random: (ptr, len) => { for (let i = 0; i < len; i += 65536) crypto.getRandomValues(heap().subarray((ptr >>> 0) + i, (ptr >>> 0) + Math.min(len, i + 65536))); },
  } }).exports;
  x = start();
  // One that crashed (out of memory, or a bug: it's thrown "unreachable") is of no more use:
  // another in its place, for the queries after, and what to say of it.
  function crashed(e) {
    let why = "";
    try { why = jsonOf(x.failed() >>> 0); } catch { /* (no memory left to say it) */ }
    x = start();
    return new Error(why ? `the engine failed: a bug (${why})` : /unreachable|out of bounds/.test(e.message) ? OUT : `the engine failed: ${e.message}`);
  }

  // An ask's { columns, rows, coarse, metres } (src/web.rs query).
  const run = (what) => {
    begun.length = 0;
    const ask = enc.encode(JSON.stringify({ ...what, build, latest, apart: !!read.apart }));
    let p;
    try { p = x.query(give(ask.length, (b) => b.set(ask))) >>> 0; } catch (e) { throw crashed(e); }
    try {
      const v = new DataView(x.memory.buffer), n = v.getUint32(p, true), bytes = heap();
      if (!bytes[p + 4]) throw new Error(dec.decode(bytes.subarray(p + 5, p + 4 + n)));
      const wide = v.getUint32(p + 5, true), long = v.getUint32(p + 9, true);
      let at = p + 13;
      const value = () => {
        const t = bytes[at++];
        if (t === 0) return null;
        if (t < 3) {
          at += 8;
          if (t === 2) return v.getFloat64(at - 8, true);
          const hi = v.getInt32(at - 4, true), n = hi * 4294967296 + v.getUint32(at - 8, true);
          return Number.isSafeInteger(n) ? n : v.getBigInt64(at - 8, true);
        }
        const len = v.getUint32(at, true);
        at += 4 + len;
        return t === 3 ? textOf(bytes, at - len, len) : bytes.slice(at - len, at);
      };
      const row = () => { const r = new Array(wide); for (let i = 0; i < wide; i++) r[i] = value(); return r; };
      const columns = row(), rows = new Array(long);
      for (let i = 0; i < long; i++) rows[i] = row();
      const some = v.getUint32(at, true), metres = v.getFloat64(at + 4, true), coarse = [];
      at += 12;
      for (let i = 0; i < some; i++) { at += 8; coarse.push({ row: v.getUint32(at - 8, true), col: v.getUint32(at - 4, true), osm: value() }); }
      return { columns, rows, ...(some && { coarse, metres }) };
    } finally { x.free(p); }
  };

  const jsonOf = (p) => {
    try { return JSON.parse(dec.decode(heap().subarray(p + 4, p + 4 + new DataView(x.memory.buffer).getUint32(p, true)))); } finally { x.free(p); }
  };
  return {
    /** A query's { columns, rows (arrays: a number, a BigInt past 2^53, a string, null, a
     *  Uint8Array) }. params: by name, without the colon. outlines: a huge shape that's only
     *  handed back is its coarse outline, within `metres` of it; `coarse` says which are:
     *  [{ row, col, osm }]. */
    query: (sql, params = {}, outlines = false) => run({ sql, params, outlines }),
    /** The whole shapes of these ids, outlines in the last answer: rows of [id, GeoJSON]. */
    wholes: (ids) => run({ wholes: ids }),
    /** What the last query, answered or not, asked of each table: [{ table, key, places, crossing, rows, times }]. */
    asked: () => jsonOf(x.asked() >>> 0),
    /** What may surprise in the last answer to this, a line each. none: it found nothing. */
    notes: (sql, none) => { const ask = enc.encode(JSON.stringify([sql, none])); return jsonOf(x.notes(give(ask.length, (b) => b.set(ask))) >>> 0); },
    /** The huge shapes it asked for: { needed (their read failed), missed (read, and didn't match),
     *  used }, each { n, bytes, top: the biggest's [name, bytes] }. */
    shapes: () => jsonOf(x.shapes() >>> 0),
    /** Its memory now, bytes. */
    get memory() { return x.memory.buffer.byteLength; },
  };
}
// A short text a character at a time, if ASCII: quicker than TextDecoder up to 16 bytes or so.
function textOf(bytes, at, len) {
  if (len > 16) return dec.decode(bytes.subarray(at, at + len));
  let s = "";
  for (let k = at; k < at + len; k++) {
    if (bytes[k] > 127) return dec.decode(bytes.subarray(at, at + len));
    s += String.fromCharCode(bytes[k]);
  }
  return s;
}
