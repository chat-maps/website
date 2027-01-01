// SPDX-License-Identifier: AGPL-3.0-only
// The SQL page's worker that runs the Rust engine (tools/sql-rs, as WASM). The bytes it asks
// for, reads.js reads: asked over a port, then waited for on shared memory (Atomics.wait,
// which a page can't, a worker can), chunk by chunk.
import { openEngine } from "./engine.js";

const WAIT_MS = 120000;
let port, ctrl, data, engine, waited = 0;

function ask(msg) {
  const t0 = performance.now(), parts = [];
  try {
    for (;;) {
      Atomics.store(ctrl, 0, 0);
      port.postMessage(msg);
      // (Woken with no answer: by the answer before's notify, late, this one being asked for
      // already. Taken for it, the bytes before were read again: rows left out, or a crash.)
      while (!Atomics.load(ctrl, 0)) if (Atomics.wait(ctrl, 0, 0, WAIT_MS) === "timed-out") throw new Error("the index took too long");
      parts.push(data.slice(0, Atomics.load(ctrl, 1)));
      if (!Atomics.load(ctrl, 2)) break;
      msg = { next: true };
    }
  } finally { waited += performance.now() - t0; }
  let all = parts[0];
  if (parts.length > 1) {
    all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (all.set(p, at), at + p.length), 0);
  }
  if (Atomics.load(ctrl, 3)) throw new Error(new TextDecoder().decode(all));
  return all;
}
// Each one's bytes: their lengths (4 bytes each), then them.
function read(wants) { return each(ask({ wants }), wants.length); }
function each(all, n) {
  const lens = new DataView(all.buffer, all.byteOffset);
  let at = 4 * n;
  return Array.from({ length: n }, (_, i) => { const n = lens.getUint32(4 * i, true); at += n; return all.subarray(at - n, at); });
}
// (After its number, how many it's of.)
read.any = (batches) => {
  const all = ask({ any: batches }), v = new DataView(all.buffer, all.byteOffset);
  return { n: v.getUint32(0, true), got: each(all.subarray(8), v.getUint32(4, true)) };
};

onmessage = async ({ data: m }) => {
  if (m.port) {
    port = m.port;
    ctrl = new Int32Array(m.ctrl);
    data = new Uint8Array(m.data);
    // (What's thrown here would go unseen: thrown again where the page hears of it.)
    try {
      const res = await fetch(new URL("furfle_sql.wasm", import.meta.url));
      if (!res.ok) throw new Error(`furfle_sql.wasm: HTTP ${res.status} (tools/sql-rs/wasm.sh makes it)`);
      engine = openEngine(await WebAssembly.compileStreaming(res), read, m.build, m.latest);
    } catch (e) { return void setTimeout(() => { throw e; }); }
    return postMessage({ ready: true });
  }
  waited = 0;
  const t0 = performance.now();
  let out;
  try {
    ask({ begin: true, budget: m.budget });
    // (Its parameters by name, without the page's colon.)
    out = m.wholes ? engine.wholes(m.wholes) : engine.query(m.sql, Object.fromEntries(Object.entries(m.bind || {}).map(([k, v]) => [k.replace(/^:/, ""), v])), m.outlines);
  } catch (e) {
    out = { error: String(e?.message || e) };
  }
  const ms = performance.now() - t0;
  // (What may surprise in it. No rows, or a count of none: it found nothing.)
  let notes = [];
  if (out.rows && !m.wholes) notes = engine.notes(m.sql, !out.rows.length || out.rows.length === 1 && out.rows[0].every((v) => v === null || v === 0));
  let scans = [], shapes = null;
  try { scans = engine.asked(); shapes = engine.shapes(); } catch { /* (the engine failed: its error says so) */ }
  postMessage({ id: m.id, ...out, notes, scans, shapes, ms, timing: { indexMs: waited, sqliteMs: ms - waited } });
};
