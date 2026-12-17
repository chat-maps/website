// A goblin sidecar's tiles in tiles.bin (#329): js/goblin/tilesbin.js, written by
// tools/goblin/tilesbin.mjs and read by js/goblin/index.js and tools/goblin/indexfile.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { encodeTiles, decodeTiles, boxOf } from "../js/goblin/tilesbin.js";
import { columnFromX, rowFromY, xFromLon, yFromLat } from "../js/gob/mercator.js";
import { openGoblin } from "../js/goblin/index.js";
import { readIndex, writeIndex } from "../tools/goblin/indexfile.mjs";

const at = (zoom, lon, lat) => (zoom ? boxOf(zoom, columnFromX(xFromLon(lon), zoom), rowFromY(yFromLat(lat), zoom)) : boxOf(0, 0, 0));

test("tiles.bin: the tiles back as listed", () => {
  const spots = [[0, 0, 0], [3, -120, 50], [9, -79.4, 43.7], [9, 151.2, -33.9], [5, -0.1, 51.5], [12, 139.7, 35.7], [9, -79.3, 43.6]];
  let offset = 0;
  const tiles = spots.map(([zoom, lon, lat], i) => {
    const t = { tip: [5, 3, 900, 70000, 12, 1e6, 901][i], zoom, bbox: at(zoom, lon, lat), features: i * 1000, head: 100 + i, wayNames: i % 2 ? 0 : 50 * i, big: i === 2 ? 5e9 : 0, chunks: [0, 7, i, 0, 300, 2, 1] };
    if (i % 3 === 1) { t.pieces = [10, 0, 2 ** 40]; t.chunks[0] = 10 + 2 ** 40; } else t.chunks[0] = 33;
    t.offset = offset;
    t.bytes = t.head + t.wayNames + t.big + t.chunks.reduce((a, c) => a + c, 0);
    offset += t.bytes;
    return t;
  });
  assert.deepEqual(decodeTiles(encodeTiles(tiles, 7)), tiles);
  assert.throws(() => encodeTiles([{ ...tiles[2], bbox: [-80, 43, -79, 44] }], 7), /isn't its grid's/);
  assert.throws(() => encodeTiles([{ ...tiles[1], offset: 1 }], 7), /aren't the sums/);
});

test("tiles.bin: a sidecar reads the same with it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tilesbin-"));
  try {
    // Two zoom-6 tiles of places, built and themed (tools/goblin/themed.mjs).
    const records = [[], []];
    for (let i = 0; i < 400; i++) {
      const x = -80 + (i % 20) * 0.15, y = 43 + Math.floor(i / 20) * 0.1;
      records[x < -78.75 ? 0 : 1].push({ t: "n", id: i + 1, tags: { amenity: i % 2 ? "cafe" : "hospital", name: `Place ${i}` }, p: [x, y] });
    }
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = records.map((rs, i) => {
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(rs)));
      return { tip: i + 1, zoom: 6, bbox: at(6, -79 + i, 44), features: rs.length };
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const root = new URL("..", import.meta.url).pathname;
    const json = join(dir, "json"), bin = join(dir, "bin");
    execFileSync("node", [join(root, "tools/goblin/themed.mjs"), join(dir, "src"), json], { env: { ...process.env, JOBS: "1" } });
    cpSync(json, bin, { recursive: true });
    execFileSync("node", [join(root, "tools/goblin/tilesbin.mjs"), bin], { stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(bin, "index.json")));
    assert.deepEqual(index.tiles, { file: "tiles.bin", count: 2 });
    // The tools' reading and writing: as it was.
    const read = readIndex(bin);
    assert.deepEqual(read.tiles.map((t) => t.bbox), tiles.map((t) => t.bbox));
    writeIndex(bin, read);
    assert.deepEqual(JSON.parse(readFileSync(join(bin, "index.json"))), index);
    const fetchIn = (out) => async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    for (const bbox of [[-82, 42, -76, 46], [-78.5, 43.5, -78, 44]]) {
      const q = { bbox, filter: (t) => t.amenity === "hospital" };
      const a = await (await openGoblin("base", { fetch: fetchIn(json) })).query(q);
      const b = await (await openGoblin("base", { fetch: fetchIn(bin) })).query(q);
      assert.ok(ids(a).length > 0);
      assert.deepEqual(ids(b), ids(a));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
