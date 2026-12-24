// The worker that runs SQLite (its own WASM build), with its tables (tables.js) answered by
// reader.js: a question goes over a port, then this waits on shared memory (Atomics.wait,
// which a page can't, a worker can) for the answer, chunk by chunk.
import sqlite3InitModule from "https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/index.mjs";
import { installTables } from "./tables.js";
import { tagsRewritten } from "./tageq.js";
import { asRun } from "./shapesql.js";
import { resultCount } from "./sqltokens.js";

const WAIT_MS = 120000;
let port, ctrl, data, db;
const scans = [];
// Where a query's time went, here: waiting for answers (askMs, the reader's time and the
// handing over), and decoding them (parseMs, part of it).
let askMs = 0, parseMs = 0;

function ask(q) {
  const t0 = performance.now();
  try { return asked(q); } finally { askMs += performance.now() - t0; }
}
function asked(q) {
  const parts = [];
  let msg = q, rowsAnswer = false;
  for (;;) {
    Atomics.store(ctrl, 0, 0);
    port.postMessage(msg);
    if (Atomics.wait(ctrl, 0, 0, WAIT_MS) === "timed-out") throw new Error("the index took too long");
    if (!parts.length) rowsAnswer = Atomics.load(ctrl, 3) === 1;
    parts.push(data.slice(0, Atomics.load(ctrl, 1)));
    if (!Atomics.load(ctrl, 2)) break;
    msg = { next: true };
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  const t0 = performance.now();
  const res = rowsAnswer ? rowsOf(all) : JSON.parse(new TextDecoder().decode(all));
  parseMs += performance.now() - t0;
  if (res.error) throw new Error(res.error);
  return res;
}

// A batch of rows as reader.js answerRows wrote it: { ...meta, n, cols: { field: column },
// text: { field: { bytes, starts } } } (x and y Int32Arrays, the rest arrays of strings;
// and each string column as its UTF-8, value i from starts[i] to starts[i + 1] - 1, for
// tables.js to hand SQLite as it is).
const dec = new TextDecoder();
function rowsOf(all) {
  const len = new DataView(all.buffer).getUint32(0, true);
  const { fields, ...meta } = JSON.parse(dec.decode(all.subarray(4, 4 + len)));
  const pad = (n) => (n + 3) & ~3;
  let at = pad(4 + len);
  const cols = {}, text = {};
  let bin = null;
  for (const [f, type, bytes] of fields) {
    if (type === "i32") cols[f] = new Int32Array(all.buffer, at, bytes / 4);
    // (pois' shape_bin, reader.js chunkOf: row i's from starts[i] to starts[i + 1].)
    else if (type === "bin") { const a = new Int32Array(all.buffer, at, bytes / 4); bin = { starts: a.subarray(0, meta.n + 1), ints: a.subarray(meta.n + 1) }; }
    else {
      const b = all.subarray(at, at + bytes), starts = new Int32Array(meta.n + 1);
      for (let k = 0, i = 1; k < b.length; k++) if (b[k] === 1) starts[i++] = k + 1;
      starts[meta.n] = bytes + 1;
      // (As strings only when asked for, then kept: a test's street, the towns' ids. Most
      // columns go to SQLite as their UTF-8, text's, and never are: decoding them all,
      // 67,000 rows' every field, was 200 ms with its garbage.)
      Object.defineProperty(cols, f, {
        enumerable: true,
        configurable: true,
        get() {
          const v = meta.n ? dec.decode(b).split("\u0001") : [];
          Object.defineProperty(cols, f, { value: v, enumerable: true, writable: true, configurable: true });
          return v;
        },
      });
      text[f] = { bytes: b, starts };
    }
    at += pad(bytes);
  }
  return { ...meta, cols, text, bin };
}

// A result row, read with SQLite's own functions, as rowMode "array" would make it (a
// number, or a BigInt past 2^53; a string; null; a Uint8Array), but without its wrappers:
// a text through TextDecoder, a copy each, and an integer through a BigInt, each value.
// (select * from addresses in the Region of Waterloo, 67,000 rows: 600,000 values, a
// third of the query's time.)
let X, capi, wasm;
function rowOf(p) {
  const n = X.sqlite3_column_count(p), row = new Array(n);
  for (let i = 0; i < n; i++) {
    switch (X.sqlite3_column_type(p, i)) {
      case 1: { const v = X.sqlite3_column_double(p, i); row[i] = Number.isSafeInteger(v) ? v : capi.sqlite3_column_int64(p, i); break; }
      case 2: row[i] = X.sqlite3_column_double(p, i); break;
      case 3: { const at = X.sqlite3_column_text(p, i), len = X.sqlite3_column_bytes(p, i); row[i] = textOf(wasm.heap8u(), at, len); break; }
      case 4: { const len = X.sqlite3_column_bytes(p, i), at = X.sqlite3_column_blob(p, i); row[i] = len ? wasm.heap8u().slice(at, at + len) : new Uint8Array(0); break; }
      default: row[i] = null;
    }
  }
  return row;
}
// UTF-8 at `at`, `len` bytes: a short one, if ASCII (most are: house numbers), a
// character at a time; else TextDecoder, quicker past 16 bytes or so (geom's ~50).
function textOf(heap, at, len) {
  if (len > 16) return dec.decode(heap.subarray(at, at + len));
  let s = "";
  for (let k = at, end = at + len; k < end; k++) {
    const c = heap[k];
    if (c > 127) return dec.decode(heap.subarray(at, at + len));
    s += String.fromCharCode(c);
  }
  return s;
}
// The database as it was opened, before each query: what an earlier one made (tables,
// views, triggers, in main or temp) dropped, and what it attached detached. (The tables of
// tables.js are eponymous: in no schema.)
function fresh() {
  for (const name of db.selectValues("select name from pragma_database_list where name not in ('main', 'temp')")) db.exec(`detach "${name.replaceAll('"', '""')}"`);
  for (const schema of ["temp", "main"]) {
    const made = db.selectArrays(`select type, name from ${schema}.sqlite_schema where type in ('view', 'trigger', 'table') and name not like 'sqlite\\_%' escape '\\' order by type = 'table'`);
    for (const [type, name] of made) db.exec(`drop ${type} if exists ${schema}."${name.replaceAll('"', '""')}"`);
  }
}
onmessage = async ({ data: m }) => {
  if (m.port) {
    port = m.port;
    ctrl = new Int32Array(m.ctrl);
    data = new Uint8Array(m.data);
    const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
    db = new sqlite3.oo1.DB(":memory:");
    ({ capi, wasm } = sqlite3);
    X = wasm.exports;
    installTables(sqlite3, db, ask, scans);
    return postMessage({ ready: sqlite3.version.libVersion });
  }
  scans.length = 0;
  ask({ begin: true, budget: m.budget });
  askMs = parseMs = 0;
  const t0 = performance.now();
  let out;
  try {
    fresh();
    const columns = [];
    const rows = [];
    const n = resultCount(m.sql);
    if (n > 1) throw new Error(`one query at a time: this has ${n} that give rows, and the page shows one result. To show them together, join them with union all (and a layer column, to tell them apart on the map)`);
    const { sql, names } = asRun(db, tagsRewritten(db, m.sql));
    db.exec({ sql, ...(m.bind ? { bind: m.bind } : {}), rowMode: "stmt", columnNames: columns, callback: (st) => { rows.push(rowOf(st.pointer)); } });
    out = { id: m.id, columns: names || columns, rows, scans };
  } catch (e) {
    out = { id: m.id, error: String(e?.message || e).replace(/^SQLITE_ERROR: sqlite3 result code \d+: /, ""), scans };
  }
  const ms = performance.now() - t0, ask1 = askMs;
  // (Index: the reader's reads and decoding. Handing over: the rest of waiting for it,
  // writing and reading the answers. SQLite: SQLite and the tables, all else.)
  const { timing } = ask({ timing: true });
  postMessage({ ...out, ms, timing: { indexMs: timing.searchMs, handoverMs: ask1 - timing.searchMs, sqliteMs: ms - ask1, parseMs, encodeMs: timing.encodeMs } });
};
