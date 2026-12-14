// Collects the OSM IDs in a local PMTiles archive's tiles at one zoom (default 14), in either of
// two schemes, told apart by the archive's metadata (name "Protomaps Basemap": protomaps):
//   openmaptiles (Planetiler's OpenMapTiles profile, as OpenFreeMap): feature id = OSM id * 10 +
//     (1 node, 2 way, 3 relation; 0 for merged features, which keep one source way's id)
//   protomaps (the Protomaps basemap): feature id = (1 node, 2 way, 3 relation) * 2^44 + OSM id;
//     merged and other features have IDs under 2^44
// (A Protomaps archive's OSM time, from its metadata, is kept too: "osm".)
//   node tools/gob-lite/tileids.mjs ARCHIVE.pmtiles OUT.json [ZOOM]
import { open } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { readTile } from './mvt.mjs';

const [path, out, zArg] = process.argv.slice(2);
const Z = +(zArg || 14);
const fh = await open(path);
const get = async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return b; };
const h = await get(0, 127), d = new DataView(h.buffer, h.byteOffset);
const u64 = (o) => Number(d.getBigUint64(o, true));
const H = { rootOfs: u64(8), rootLen: u64(16), leafOfs: u64(40), dataOfs: u64(56), ic: h[97], tc: h[98] };
const unz = (b, c) => (c === 2 ? gunzipSync(b) : b);
function parseDir(b) {
  let p = 0; const n = () => { let v = 0, s = 1, c; do { c = b[p++]; v += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return v; };
  const cnt = n(), e = []; let last = 0;
  for (let i = 0; i < cnt; i++) { last += n(); e.push({ id: last }); }
  for (const x of e) x.run = n(); for (const x of e) x.len = n();
  for (let i = 0; i < cnt; i++) { const v = n(); e[i].ofs = v === 0 && i > 0 ? e[i - 1].ofs + e[i - 1].len : v - 1; }
  return e;
}
let first = 0; for (let t = 0; t < Z; t++) first += 4 ** t;
const last = first + 4 ** Z;
const ids = { node: new Set(), way: new Set(), relation: new Set(), other: 0 };
const PM = 2 ** 44;
let meta = await get(u64(24), u64(32));
meta = JSON.parse(unz(meta, H.ic));
const scheme = meta.name === "Protomaps Basemap" ? "protomaps" : "openmaptiles";
const osmTime = meta["planetiler:osm:osmosisreplicationtime"];
const byLayer = {};
let tiles = 0;
async function walk(entries) {
  for (const e of entries) {
    if (e.run === 0) { await walk(parseDir(unz(await get(H.leafOfs + e.ofs, e.len), H.ic))); continue; }
    if (e.id + e.run <= first || e.id >= last) continue;
    const layers = readTile(unz(await get(H.dataOfs + e.ofs, e.len), H.tc));
    tiles += Math.min(e.id + e.run, last) - Math.max(e.id, first);   // run-length: identical tiles
    for (const [name, L] of Object.entries(layers)) for (const f of L.features) {
      if (f.id === undefined) continue;
      // (Over 2^53, read inexactly: not an OSM feature's, a few in OpenMapTiles' archives.)
      if (f.id > Number.MAX_SAFE_INTEGER) { ids.other++; byLayer[name] = (byLayer[name] || 0) + 1; continue; }
      let type, osm;
      if (scheme === "protomaps") { type = Math.floor(f.id / PM); osm = f.id % PM; }
      else { type = f.id % 10; osm = Math.floor(f.id / 10); }
      // 0: merged features (buildings, lines) keep one source way's id, but the app
      // can't pick one way out of them (js/goblin/index.js SUFFIX): counted as other, so
      // the way keeps its own shape.
      const set = type === 1 ? ids.node : type === 2 ? ids.way : type === 3 ? ids.relation : null;
      if (set) set.add(osm); else ids.other++;
      byLayer[name] = (byLayer[name] || 0) + 1;
    }
  }
}
await walk(parseDir(unz(await get(H.rootOfs, H.rootLen), H.ic)));
console.log(`z${Z} (${scheme}): ${tiles} tiles; ids: ${ids.node.size} nodes, ${ids.way.size} ways, ${ids.relation.size} relations, ${ids.other} other`);
console.log('features by layer:', JSON.stringify(byLayer));
// Written a piece at a time: a country's IDs as one string would be longer than a JS string can be.
const fo = await open(out, 'w');
await fo.write(JSON.stringify({ zoom: Z, ...(scheme === "protomaps" ? { scheme, osm: osmTime } : {}) }).slice(0, -1));
for (const k of ['node', 'way', 'relation']) {
  await fo.write(`,"${k}":[`);
  let batch = [], first = true;
  const flush = async () => { if (batch.length) { await fo.write((first ? '' : ',') + batch.join(',')); first = false; batch = []; } };
  for (const x of ids[k]) { batch.push(x); if (batch.length === 1e6) await flush(); }
  await flush();
  await fo.write(']');
}
await fo.write('}');
await fo.close();
