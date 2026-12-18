// The worker that runs SQLite (its own WASM build), with its tables (tables.js) answered by
// reader.js: a question goes over a port, then this waits on shared memory (Atomics.wait,
// which a page can't, a worker can) for the answer, chunk by chunk.
import sqlite3InitModule from "https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/index.mjs";
import { installTables } from "./tables.js";

const WAIT_MS = 120000;
let port, ctrl, data, db;
const scans = [];

function ask(q) {
  const parts = [];
  let msg = q;
  for (;;) {
    Atomics.store(ctrl, 0, 0);
    port.postMessage(msg);
    if (Atomics.wait(ctrl, 0, 0, WAIT_MS) === "timed-out") throw new Error("the index took too long");
    parts.push(data.slice(0, Atomics.load(ctrl, 1)));
    if (!Atomics.load(ctrl, 2)) break;
    msg = { next: true };
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  const res = JSON.parse(new TextDecoder().decode(all));
  if (res.error) throw new Error(res.error);
  return res;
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
  const t0 = performance.now();
  scans.length = 0;
  try {
    ask({ begin: true, budget: m.budget });
    const columns = [];
    const rows = db.exec({ sql: m.sql, rowMode: "array", returnValue: "resultRows", columnNames: columns });
    postMessage({ id: m.id, columns, rows, scans, ms: performance.now() - t0 });
  } catch (e) {
    postMessage({ id: m.id, error: String(e?.message || e).replace(/^SQLITE_ERROR: sqlite3 result code \d+: /, ""), scans, ms: performance.now() - t0 });
  }
};
