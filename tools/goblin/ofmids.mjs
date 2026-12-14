// The OSM IDs in OpenFreeMap's live z14 tiles over a box, for tools/goblin/build.mjs:
// what the basemap the app draws will be able to draw by ID. {zoom, build, node[], way[], relation[]}.
// The tiles' IDs are osm id * 10 + 1 (node), 2 (way), 3 (relation) or 0 (ways merged: left
// out, as the feature is many ways, a tile's buildings say, under one of their IDs).
//   node tools/goblin/ofmids.mjs w,s,e,n OUT.json
// tools/goblin-rs predict-ids makes the same file from a GOB, by the tileset's rules, without the tiles.
import { writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { readTile } from "../gob-lite/mvt.mjs";

const [box, out] = process.argv.slice(2);
const [w, s, e, n] = box.split(",").map(Number);
const Z = 14;
const tx = (lon) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const ty = (lat) => Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** Z);
const tilejson = await (await fetch("https://tiles.openfreemap.org/planet")).json();
const template = tilejson.tiles[0];
const build = /planet\/([^/]+)\//.exec(template)?.[1];
const jobs = [];
for (let x = tx(w); x <= tx(e); x++) for (let y = ty(n); y <= ty(s); y++) jobs.push([x, y]);
const ids = [new Set(), new Set(), new Set()];
let done = 0, bytes = 0, next = 0;
async function get(x, y) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(template.replace("{z}", Z).replace("{x}", x).replace("{y}", y)).catch((err) => ({ ok: false, status: err.message }));
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    if (res.status === 404 || res.status === 204) return null;
    if (attempt === 4) throw new Error(`tile ${Z}/${x}/${y}: ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < jobs.length) {
    const [x, y] = jobs[next++];
    let buf = await get(x, y);
    if (!buf) continue;
    bytes += buf.length;
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
    for (const layer of Object.values(readTile(buf))) {
      for (const f of layer.features) {
        if (f.id === undefined) continue;
        const kind = f.id % 10, id = Math.floor(f.id / 10);
        if (kind === 1) ids[0].add(id);
        else if (kind === 2) ids[1].add(id);
        else if (kind === 3) ids[2].add(id);
      }
    }
    if (++done % 200 === 0) console.log(`${done}/${jobs.length} tiles, ${(bytes / 1e6).toFixed(0)} MB`);
  }
}));
await writeFile(out, JSON.stringify({ zoom: Z, build, bbox: [w, s, e, n], node: [...ids[0]], way: [...ids[1]], relation: [...ids[2]] }));
console.log(`OpenFreeMap ${build}: ${jobs.length} tiles, ${(bytes / 1e6).toFixed(0)} MB; ${ids[0].size} nodes, ${ids[1].size} ways, ${ids[2].size} relations`);
