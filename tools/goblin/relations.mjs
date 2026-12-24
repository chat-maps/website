// Every relation of a sidecar, looked up by its id in the packs built from it (#685:
// relations.bin, js/goblin/index.js relation), as the browser reads them: each found,
// itself, and an id no relation has, none. And its ways and nodes the same (#798: ways.bin,
// nodes.bin, byId), every 50th of each (SAMPLE, else; 1: every one).
//   node tools/goblin/relations.mjs SIDECAR PACKS
import { readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { decodeRecords } from "./recbin.mjs";
import { openGoblin } from "../../js/goblin/index.js";
import { unpackSync } from "./unpack.mjs";

const [src, packs] = process.argv.slice(2);
if (!packs) throw new Error("usage: relations.mjs SIDECAR PACKS");
const sidecar = JSON.parse(readFileSync(`${src}/index.json`, "utf8"));
const ext = sidecar.tileExt || "json.gz";
const ids = new Set();
const others = { way: new Set(), node: new Set() };
for (const t of sidecar.tiles) {
  const data = readFileSync(`${src}/tiles/${t.tip}.${ext}`);
  const raw = ext.endsWith(".zst") ? zstdDecompressSync(data) : unpackSync(data);
  for (const r of ext.startsWith("rec.") ? decodeRecords(raw) : JSON.parse(raw.toString())) if (r.t === "r") ids.add(r.id); else others[r.t === "w" ? "way" : "node"].add(r.id);
}
const fetch = async (url, opts) => {
  const all = readFileSync(`${packs}/${url.slice("packs/".length).split("?")[0]}`);
  const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
  return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
};
const g = await openGoblin("packs", { fetch });
const bytes = [];
for (const id of ids) {
  const fc = await g.relation(id);
  if (fc.features.length !== 1 || fc.features[0].id !== `relation/${id}`) throw new Error(`r${id}: ${fc.features.map((f) => f.id)}`);
  bytes.push(fc.stats.bytes);
}
for (const id of [Math.max(...ids) + 1, 1e13]) if ((await g.relation(id)).features.length) throw new Error(`r${id}: found`);
bytes.sort((a, b) => a - b);
console.log(`${ids.size} relations, each found by its id; reads ${(bytes[bytes.length >> 1] / 1e3).toFixed(0)} kB (median), ${(bytes.at(-1) / 1e3).toFixed(0)} kB at most`);
const every = +(process.env.SAMPLE || 50);
for (const type of ["way", "node"]) {
  const all = [...others[type]].sort((a, b) => a - b), got = [];
  for (let i = 0; i < all.length; i += every) {
    const id = all[i], fc = await g.byId(type, id);
    if (fc.features.length < 1 || fc.features.some((f) => f.id !== `${type}/${id}`)) throw new Error(`${type[0]}${id}: ${fc.features.map((f) => f.id)}`);
    got.push(fc.stats.bytes);
  }
  for (const id of [all.at(-1) + 1, 1e12 - 1]) if ((await g.byId(type, id)).features.length) throw new Error(`${type[0]}${id}: found`);
  got.sort((a, b) => a - b);
  console.log(`${got.length} of ${all.length} ${type}s, each found by its id; reads ${(got[got.length >> 1] / 1e3).toFixed(0)} kB (median), ${(got.at(-1) / 1e3).toFixed(0)} kB at most`);
}
