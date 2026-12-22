// The worker that runs SQLite (its own WASM build), with its tables (tables.js) answered by
// reader.js: a question goes over a port, then this waits on shared memory (Atomics.wait,
// which a page can't, a worker can) for the answer, chunk by chunk.
import sqlite3InitModule from "https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/index.mjs";
import { installTables } from "./tables.js";
import { tagEqAsTagIs } from "./tageq.js";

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
  for (const [f, type, bytes] of fields) {
    if (type === "i32") cols[f] = new Int32Array(all.buffer, at, bytes / 4);
    else {
      const b = all.subarray(at, at + bytes), starts = new Int32Array(meta.n + 1);
      for (let k = 0, i = 1; k < b.length; k++) if (b[k] === 1) starts[i++] = k + 1;
      starts[meta.n] = bytes + 1;
      cols[f] = meta.n ? dec.decode(b).split("\u0001") : [];
      text[f] = { bytes: b, starts };
    }
    at += pad(bytes);
  }
  return { ...meta, cols, text };
}

onmessage = async ({ data: m }) => {
  if (m.port) {
    port = m.port;
    ctrl = new Int32Array(m.ctrl);
    data = new Uint8Array(m.data);
    const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
    db = new sqlite3.oo1.DB(":memory:");
    installTables(sqlite3, db, ask, scans);
    return postMessage({ ready: sqlite3.version.libVersion });
  }
  scans.length = 0;
  ask({ begin: true, budget: m.budget });
  askMs = parseMs = 0;
  const t0 = performance.now();
  let out;
  try {
    const columns = [];
    const rows = db.exec({ sql: tagEqAsTagIs(m.sql), ...(m.bind ? { bind: m.bind } : {}), rowMode: "array", returnValue: "resultRows", columnNames: columns });
    out = { id: m.id, columns, rows, scans };
  } catch (e) {
    out = { id: m.id, error: String(e?.message || e).replace(/^SQLITE_ERROR: sqlite3 result code \d+: /, ""), scans };
  }
  const ms = performance.now() - t0, ask1 = askMs;
  // (Index: the reader's reads and decoding. Handing over: the rest of waiting for it,
  // writing and reading the answers. SQLite: SQLite and the tables, all else.)
  const { timing } = ask({ timing: true });
  postMessage({ ...out, ms, timing: { indexMs: timing.searchMs, handoverMs: ask1 - timing.searchMs, sqliteMs: ms - ask1, parseMs, encodeMs: timing.encodeMs } });
};
