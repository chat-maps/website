// SPDX-License-Identifier: AGPL-3.0-only
// A tile's themes in blocks (#724, goblin-rs themed BLOCK): each block with its box, so a
// small box reads only the blocks it meets, and finds what the whole themes would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { encodeTiles, decodeTiles, blockBox } from "../js/goblin/tilesbin.js";
import { goblin } from "./goblin.helper.mjs";

test("blockBox: a tile's width before it to two after, 0 and 255 unbounded", () => {
  const tile = [0, 0, 1, 2];
  assert.deepEqual(blockBox(tile, [85, 85, 170, 170]), [0, 0, 1, 2]);
  assert.deepEqual(blockBox(tile, [0, 0, 255, 255]), [-Infinity, -Infinity, Infinity, Infinity]);
  assert.deepEqual(blockBox(tile, [1, 1, 254, 254]).map((v) => Math.round(v * 1000) / 1000), [-0.988, -1.976, 1.988, 3.976]);
});

// Roads and buildings over a zoom-8 tile's box, in no order (as the sidecar has them), and
// a few cafés.
const box = [-81.5625, 43.06889, -80.15625, 44.08758];
const records = [];
let seed = 3;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
for (let i = 0; i < 40000; i++) {
  const x = box[0] + rnd() * (box[2] - box[0]) * 0.98, y = box[1] + rnd() * (box[3] - box[1]) * 0.98;
  if (i % 2) records.push({ t: "w", id: 1000 + i, tags: { highway: "residential", name: `Street ${i % 97}` }, g: { type: "LineString", coordinates: [[x, y], [x + 0.003, y + 0.002], [x + 0.006, y + 0.001]] } });
  else records.push({ t: "w", id: 1000 + i, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[x, y], [x + 0.0003, y], [x + 0.0003, y + 0.0002], [x, y + 0.0002], [x, y]]] } });
}
for (let i = 0; i < 50; i++) records.push({ t: "n", id: 10 + i, tags: { amenity: "cafe", name: `Café ${i}` }, p: [box[0] + rnd() * 1.3, box[1] + rnd() * 0.9] });

test("goblin blocks: a small box reads the blocks it meets, and finds the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "blocks-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 8, bbox: box, features: records.length }] }));
    const [off, on] = [join(dir, "off"), join(dir, "on")];
    goblin(["themed", join(dir, "src"), off], { env: { ...process.env, JOBS: "1", BLOCK: "0" }, stdio: "ignore" });
    goblin(["themed", join(dir, "src"), on], { env: { ...process.env, JOBS: "1", BLOCK: "4096" }, stdio: "ignore" });
    // (4 kB: zstd squeezes these made-up records into a third of gzip's bytes, #845, and a
    // theme's blocks are its compressed bytes over BLOCK; real data, gzip's size.)
    const [a, b] = [off, on].map((d) => JSON.parse(readFileSync(join(d, "index.json"))).tiles[0]);
    assert.equal(a.blocks, undefined, "none with BLOCK=0");
    assert.ok(b.blocks[1].length > 2 && b.blocks[5].length > 2, "buildings and roads in blocks");
    assert.deepEqual(b.blocks[0], [], "poi in its pieces, not blocks");
    // (Each part has a box, #1364.)
    assert.ok(b.chunks.every((n, i) => !i || !n || b.blocks[i].length), "a theme with records, a block at least");
    assert.equal(b.pieceBoxes.length, b.pieces.length);
    for (let i = 1; i < 7; i++) if (b.blocks[i].length) assert.equal(b.blocks[i].reduce((n, x) => n + x[0], 0), b.chunks[i], `theme ${i}: its blocks' sizes, its chunk's`);
    // (tiles.bin: version 2, with them.)
    assert.deepEqual(decodeTiles(encodeTiles([b], 7))[0].blocks, b.blocks);
    assert.deepEqual(decodeTiles(encodeTiles([a], 7))[0].blocks, undefined);
    // (The packs read back as the sidecar's records: tools/goblin/roundtrip.mjs.)
    execFileSync("node", [new URL("../tools/goblin/roundtrip.mjs", import.meta.url).pathname, join(dir, "src"), on], { stdio: "ignore" });
    const open = (d) => openGoblin("base", { fetch: async (url, opts) => {
      const all = readFileSync(join(d, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    } });
    const ids = (fc) => fc.features.map((f) => f.properties["@type"] + f.properties["@id"]).sort();
    let [bytesA, bytesB] = [0, 0];
    for (let k = 0; k < 12; k++) {
      const x = box[0] + rnd() * 1.3, y = box[1] + rnd() * 0.9, q = [x, y, x + 0.01, y + 0.005];
      for (const filter of [() => true, (t) => !!t.highway, (t) => t.amenity === "cafe"]) {
        const [qa, qb] = [await (await open(off)).query({ bbox: q, filter, shapes: false }), await (await open(on)).query({ bbox: q, filter, shapes: false })];
        assert.deepEqual(ids(qb), ids(qa), `${q}`);
        if (filter.length === 0) { bytesA += qa.stats.bytes; bytesB += qb.stats.bytes; }
      }
    }
    assert.ok(bytesB < bytesA / 2, `a small box reads less: ${bytesB} against ${bytesA}`);
    // (The whole tile: the same, every block read.)
    const [wa, wb] = [await (await open(off)).query({ bbox: box, filter: () => true, shapes: false }), await (await open(on)).query({ bbox: box, filter: () => true, shapes: false })];
    assert.deepEqual(ids(wb), ids(wa));
    assert.equal(wb.features.length, records.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
