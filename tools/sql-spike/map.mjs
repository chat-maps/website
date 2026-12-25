// SPDX-License-Identifier: AGPL-3.0-only
// What the map would pay: every record with a tag in a place's tiles, as JS objects, by
// js/goblin's decoder and by the spike as WASM (JSON, parsed), from the same blocks, both warm.
//   node tools/sql-spike/map.mjs CUT [PKG]
import { readFileSync, openSync, readSync, statSync } from "node:fs";
import { decodeTile } from "../../js/goblin/codec.js";
import { unpack } from "../../js/goblin/unpack.js";
const cut = process.argv[2], pkg = new URL(`${process.argv[3] || "target/pkg"}/`, import.meta.url);
const { default: init, query } = await import(new URL("sql_spike.js", pkg));
let log = [];
const read = (file, at, n) => {
  const p = `${cut}/${file}`, b = new Uint8Array(n < 0 ? statSync(p).size : n);
  readSync(openSync(p), b, 0, b.length, at);
  if (/^tiles\.\d+\.pack/.test(file)) log.push(b);
  return b;
};
globalThis.spikeRead = read;
globalThis.spikeLap = () => {};
await init({ module_or_path: readFileSync(new URL("sql_spike_bg.wasm", pkg)) });
const dict = async (id) => new Uint8Array(readFileSync(`${cut}/dicts/${id}.zdict`));
const median = (v) => v.sort((a, b) => a - b)[v.length >> 1];
for (const [k, v] of [["amenity", "cafe"], ["highway", "footway"], ["building", "yes"]]) {
  const js = [], rs = [];
  let n = 0, m = 0, own = 0;
  for (let i = 0; i < 9; i++) {
    log = [];
    let t = performance.now();
    m = JSON.parse(query("r2062153", k, v, "records")).length;
    rs.push(performance.now() - t);
    const blocks = log;
    t = performance.now();
    n = 0;
    for (const b of blocks) {
      const raw = await unpack(b, dict);
      if (raw[0] === 123) { JSON.parse(new TextDecoder().decode(raw)); continue; } // (a head)
      for (const r of (await decodeTile(raw, (tags) => tags[k] === v)).filter?.((r) => r.tags[k] === v) ?? []) { if (r.g) own += r.g.coordinates.length; n++; }
    }
    js.push(performance.now() - t);
  }
  console.log(`${k}=${v}`.padEnd(18), `JS ${median(js).toFixed(0)} ms (${n})   WASM and JSON.parse ${median(rs).toFixed(0)} ms (${m})`);
}
