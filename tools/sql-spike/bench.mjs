// SPDX-License-Identifier: AGPL-3.0-only
// The same queries from a cut: the JS engine (tools/sql/index.mjs, one session, warmed up on
// other queries) and the spike as WASM (its reads by fs, waited for), in one Node.
//   node tools/sql-spike/bench.mjs CUT [PKG]
import { readFileSync, openSync, readSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { openSql } from "../sql/index.mjs";
const pkg = new URL(`${process.argv[3] || "target/pkg"}/`, import.meta.url);
const { default: init, query } = await import(new URL("sql_spike.js", pkg));
const cut = process.argv[2], place = "r2062153";
const files = new Map();
let bytes = 0;
globalThis.spikeRead = (file, at, n) => {
  const p = `${cut}/${file}`;
  if (!files.has(p)) files.set(p, openSync(p));
  const b = new Uint8Array(n < 0 ? statSync(p).size : n);
  bytes += readSync(files.get(p), b, 0, b.length, at);
  return b;
};
globalThis.spikeLap = () => {};
const median = (v) => v.sort((a, b) => a - b)[v.length >> 1];
const KINDS = [["amenity", "cafe"], ["leisure", "park"], ["building", "retail"], ["highway", "footway"], ["highway", "residential"], ["building", "yes"]];
const sql = ([k, v]) => `select count(*) from pois where tags ->> '${k}' = '${v}' and within(geom, 'Kitchener')`;
const wasm = readFileSync(new URL("sql_spike_bg.wasm", pkg));
let t = performance.now();
await init({ module_or_path: wasm });
console.log(`WASM: compiled and started in ${(performance.now() - t).toFixed(0)} ms`);
const js = KINDS.map(() => []), first = [], rs = KINDS.map(() => []), counts = KINDS.map(() => [0, 0]);
for (let i = 0; i < 5; i++) {
  t = performance.now();
  const db = await openSql({ cut });
  await db.query("select 1");
  first.push(performance.now() - t);
  for (const v of ["school", "bank", "fuel", "pharmacy"]) await db.query(sql(["amenity", v]));
  for (const [k, kind] of KINDS.entries()) {
    t = performance.now();
    const r = await db.query(sql(kind));
    js[k].push(performance.now() - t);
    counts[k][0] = r.rows[0]["count(*)"] ?? r.rows[0][0];
  }
  await db.close();
}
query(place, "amenity", "school", "sql");
for (let i = 0; i < 9; i++) for (const [k, [key, value]] of KINDS.entries()) {
  t = performance.now();
  counts[k][1] = query(place, key, value, "sql");
  rs[k].push(performance.now() - t);
}
console.log(`JS engine: started in ${median(first).toFixed(0)} ms`);
for (const [k, kind] of KINDS.entries()) console.log(`${kind.join("=").padEnd(20)} JS ${median(js[k]).toFixed(0).padStart(5)} ms (${counts[k][0]})   WASM ${median(rs[k]).toFixed(0).padStart(5)} ms (${counts[k][1]})`);
