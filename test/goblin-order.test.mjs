// A sidecar's tiles in the quadtree's order, and its pack cut by their places (#432): so two
// builds' packs differ where their tiles do (js/goblin/tilesbin.js inTileOrder, goblin-rs
// themed; goblin-rs cellparts, its cuts tested in its own unit tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { quadkey, inTileOrder, boxOf } from "../js/goblin/tilesbin.js";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";

const tile = (zoom, col, row, tip) => ({ tip, zoom, bbox: boxOf(zoom, col, row) });

test("tiles: in the quadtree's order, each before the tiles in it", () => {
  assert.equal(quadkey(tile(0, 0, 0)), "");
  assert.equal(quadkey(tile(1, 1, 0)), "3");
  assert.equal(quadkey(tile(2, 1, 2)), "13");
  const tiles = [tile(2, 3, 3, 1), tile(1, 0, 0, 2), tile(2, 0, 1, 3), tile(0, 0, 0, 4), tile(1, 1, 1, 5), tile(2, 1, 0, 6)];
  assert.deepEqual(inTileOrder(tiles).map((t) => t.tip), [4, 2, 6, 3, 5, 1]);
  // On a Hilbert curve (#529): a zoom's tiles one after another are neighbours.
  const grid = [];
  for (let col = 0; col < 16; col++) for (let row = 0; row < 16; row++) grid.push({ ...tile(4, col, row), col, row });
  inTileOrder(grid).forEach((t, i, l) => i && assert.equal(Math.abs(t.col - l[i - 1].col) + Math.abs(t.row - l[i - 1].row), 1));
});

test("pack parts: themed's in the quadtree's order, cut between them, read the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cellparts-"));
  try {
    // Four zoom-6 tiles of places, listed out of order.
    const cells = [[17, 23], [16, 22], [17, 22], [16, 23]];
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = cells.map(([col, row], i) => {
      const bbox = boxOf(6, col, row);
      const rs = [];
      for (let j = 0; j < 300; j++) rs.push({ t: "n", id: i * 1000 + j + 1, tags: { amenity: j % 2 ? "cafe" : "hospital", name: `Place ${i} ${j}`, note: "x".repeat(200 + ((i * 7919 + j * 104729) % 300)) }, p: [bbox[0] + ((j % 17) + 0.5) * (bbox[2] - bbox[0]) / 17, bbox[1] + ((Math.floor(j / 17) % 17) + 0.5) * (bbox[3] - bbox[1]) / 17] });
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.zst`), zstdCompressSync(JSON.stringify(rs)));
      return { tip: i + 1, zoom: 6, bbox, features: rs.length };
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const whole = join(dir, "whole"), cut = join(dir, "cut");
    for (const out of [whole, cut]) goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1", PART_MAX: "1e9" } });
    const index = JSON.parse(readFileSync(join(cut, "index.json")));
    assert.deepEqual(index.tiles.map((t) => t.tip), [2, 4, 1, 3], "in the quadtree's order");
    // Parts of a tile each, at most: no two fit in one.
    const max = Math.max(...index.tiles.map((t) => t.bytes));
    goblin(["cellparts", cut], { env: { ...process.env, PART_MAX: String(max) }, stdio: "ignore" });
    const after = JSON.parse(readFileSync(join(cut, "index.json")));
    assert.equal(after.cut, "hash");
    assert.deepEqual(after.parts, index.tiles.map((t) => t.offset));
    assert.deepEqual(readdirSync(cut).filter((f) => f.endsWith(".pack")).sort(), ["tiles.0.pack", "tiles.1.pack", "tiles.2.pack", "tiles.3.pack"]);
    assert.deepEqual(after.tiles, index.tiles);
    const bytes = (d, files) => Buffer.concat(files.map((f) => readFileSync(join(d, f))));
    assert.ok(bytes(cut, [0, 1, 2, 3].map((i) => `tiles.${i}.pack`)).equals(bytes(whole, ["tiles.pack"])));
    const fetchIn = (out) => async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base/".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const q = { bbox: [-90, 30, 0, 60], filter: (t) => t.amenity === "hospital" };
    const a = await (await openGoblin("base", { fetch: fetchIn(whole) })).query(q);
    const b = await (await openGoblin("base", { fetch: fetchIn(cut) })).query(q);
    assert.equal(ids(a).length, 600);
    assert.deepEqual(ids(b), ids(a));
    // Parts smaller than a tile (#534): a tile cut inside, between its pieces; the same bytes,
    // and the same features read.
    const inside = join(dir, "inside");
    goblin(["themed", join(dir, "src"), inside], { env: { ...process.env, JOBS: "1", PART_MAX: "1e9" } });
    const small = Math.floor(max / 3);
    goblin(["cellparts", inside], { env: { ...process.env, PART_MAX: String(small) }, stdio: "ignore" });
    const cutIndex = JSON.parse(readFileSync(join(inside, "index.json")));
    const cutTiles = cutIndex.tiles;
    assert.ok(cutIndex.parts.length > cutTiles.length, `${cutIndex.parts.length} parts`);
    assert.ok(cutTiles.every((t) => cutIndex.parts.includes(t.offset)), "each tile starts a part");
    const files = cutIndex.parts.map((_, i) => `tiles.${i}.pack`);
    assert.ok(bytes(inside, files).equals(bytes(whole, ["tiles.pack"])));
    // Each part at most PART_MAX, but one piece alone (a poi piece, a theme) that's bigger.
    const units = new Set(cutTiles.flatMap((t) => { let at = t.offset; return [t.head, t.wayNames || 0, ...(t.pieces || [t.chunks[0]]), ...t.chunks.slice(1), t.big || 0].map((n) => { const u = [at, n]; at += n; return u; }).filter(([, n]) => n > 0).map(([a]) => a); }));
    cutIndex.parts.forEach((s, i) => assert.ok(units.has(s), `part ${i} starts at a piece`));
    const len = (i) => readFileSync(join(inside, files[i])).length;
    files.forEach((_, i) => {
      const [a, b] = [cutIndex.parts[i], cutIndex.parts[i] + len(i)];
      assert.ok(len(i) <= small || ![...units].some((u) => u > a && u < b), `part ${i}: ${len(i)} bytes, more than one piece`);
    });
    const c = await (await openGoblin("base", { fetch: fetchIn(inside) })).query(q);
    assert.deepEqual(ids(c), ids(a));
    // A pack not in that order (from an older themed): refused.
    const old = JSON.parse(readFileSync(join(whole, "index.json")));
    writeFileSync(join(whole, "index.json"), JSON.stringify({ ...old, tiles: [old.tiles[1], old.tiles[0], ...old.tiles.slice(2)] }));
    assert.throws(() => goblin(["cellparts", whole], { stdio: "pipe" }), /quadtree's order/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
