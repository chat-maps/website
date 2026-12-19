// A sidecar's tiles in the quadtree's order, and its pack cut at its cells (#432): so two
// builds' packs differ where their tiles do (js/goblin/tilesbin.js inTileOrder, goblin-rs
// themed and tools/goblin/themed.mjs; js/goblin/parts.js cellCuts, tools/goblin/cellparts.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { quadkey, inTileOrder, boxOf } from "../js/goblin/tilesbin.js";
import { cellCuts } from "../js/goblin/parts.js";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";

const tile = (zoom, col, row, tip) => ({ tip, zoom, bbox: boxOf(zoom, col, row) });

test("tiles: in the quadtree's order, each before the tiles in it", () => {
  assert.equal(quadkey(tile(0, 0, 0)), "");
  assert.equal(quadkey(tile(1, 1, 0)), "1");
  assert.equal(quadkey(tile(2, 1, 2)), "21");
  const tiles = [tile(2, 3, 3, 1), tile(1, 0, 0, 2), tile(2, 0, 1, 3), tile(0, 0, 0, 4), tile(1, 1, 1, 5), tile(2, 1, 0, 6)];
  assert.deepEqual(inTileOrder(tiles).map((t) => t.tip), [4, 2, 6, 3, 5, 1]);
});

test("pack parts: a cell's tiles together while they fit, else its four cells'", () => {
  const keys = ["", "0", "00", "01", "1", "2", "20", "21", "3"];
  const sizes = [5, 3, 3, 3, 4, 2, 6, 6, 1];
  assert.deepEqual(cellCuts(sizes, keys, 100), [[0, 9]]);
  // (The world's tile, then cells 0, 1, 2 and 3; cell 2's own and its cells, apart.)
  assert.deepEqual(cellCuts(sizes, keys, 10), [[0, 1], [1, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9]]);
  // A tile bigger than any part: its own.
  assert.deepEqual(cellCuts([50], ["0"], 10), [[0, 1]]);
  // One that grows: its cell's parts change, no other's (by size, all after it would).
  const grown = cellCuts(sizes.map((n, i) => (i === 7 ? 7 : n)), keys, 10);
  assert.deepEqual(grown, cellCuts(sizes, keys, 10));
  const more = cellCuts(sizes.map((n, i) => (i === 2 ? 6 : n)), keys, 10);
  assert.deepEqual(more, [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9]]);
  assert.throws(() => cellCuts([1, 1, 1], ["", "1", "0"], 1), /aren't all in it/);
});

test("pack parts: themed's in the quadtree's order, cut at its cells, read the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cellparts-"));
  try {
    // Four zoom-6 tiles of places, listed out of order.
    const cells = [[17, 23], [16, 22], [17, 22], [16, 23]];
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = cells.map(([col, row], i) => {
      const bbox = boxOf(6, col, row);
      const rs = [];
      for (let j = 0; j < 300; j++) rs.push({ t: "n", id: i * 1000 + j + 1, tags: { amenity: j % 2 ? "cafe" : "hospital", name: `Place ${i} ${j}`, note: "x".repeat(200 + ((i * 7919 + j * 104729) % 300)) }, p: [bbox[0] + ((j % 17) + 0.5) * (bbox[2] - bbox[0]) / 17, bbox[1] + ((Math.floor(j / 17) % 17) + 0.5) * (bbox[3] - bbox[1]) / 17] });
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(rs)));
      return { tip: i + 1, zoom: 6, bbox, features: rs.length };
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const root = new URL("..", import.meta.url).pathname;
    const whole = join(dir, "whole"), cut = join(dir, "cut");
    for (const out of [whole, cut]) goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1", PART_MAX: "1e9" } });
    const index = JSON.parse(readFileSync(join(cut, "index.json")));
    assert.deepEqual(index.tiles.map((t) => t.tip), [2, 3, 4, 1], "in the quadtree's order");
    // Parts of a tile each, at most: each cell its own.
    const max = Math.max(...index.tiles.map((t) => t.bytes));
    execFileSync("node", [join(root, "tools/goblin/cellparts.mjs"), cut], { env: { ...process.env, PART_MAX: String(max) }, stdio: "ignore" });
    const after = JSON.parse(readFileSync(join(cut, "index.json")));
    assert.equal(after.cut, "cells");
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
    // A pack not in that order (from an older themed): refused.
    const old = JSON.parse(readFileSync(join(whole, "index.json")));
    writeFileSync(join(whole, "index.json"), JSON.stringify({ ...old, tiles: [old.tiles[1], old.tiles[0], ...old.tiles.slice(2)] }));
    assert.throws(() => execFileSync("node", [join(root, "tools/goblin/cellparts.mjs"), whole], { stdio: "pipe" }), /quadtree's order/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
