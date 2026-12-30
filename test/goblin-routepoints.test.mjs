// SPDX-License-Identifier: AGPL-3.0-only
// Routes blocks by their rows' points (#724, goblin-rs themed): routes along the curve by
// their points, each block with its points' box too (tiles.bin version 3), so that the SQL
// page's pois skip a block whose rows' points miss its box, however far their routes reach
// (tools/sql-rs/src/tiles.rs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeTiles, decodeTiles } from "../js/goblin/tilesbin.js";
import { labelPoint } from "../js/shared/measure.js";
import { goblin } from "./goblin.helper.mjs";

// Bus routes over a zoom-8 tile's box, each a long zigzag across much of it, its point
// the build's (its line's label point: halfway along it, #582, #933).
const box = [-81.5625, 43.06889, -80.15625, 44.08758];
const records = [];
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
for (let i = 0; i < 3000; i++) {
  const line = Array.from({ length: 12 }, () => [box[0] + rnd() * (box[2] - box[0]) * 0.98, box[1] + rnd() * (box[3] - box[1]) * 0.98]);
  const b = [Math.min(...line.map((p) => p[0])), Math.min(...line.map((p) => p[1])), Math.max(...line.map((p) => p[0])), Math.max(...line.map((p) => p[1]))];
  records.push({ t: "r", id: 100 + i, tags: { type: "route", route: "bus", ref: `${i}` }, p: labelPoint({ type: "LineString", coordinates: line }), b, g: { type: "LineString", coordinates: line } });
}

test("goblin routes: a points' box on each block", async () => {
  const dir = mkdtempSync(join(tmpdir(), "routepoints-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 8, bbox: box, features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1", BLOCK: "8192" }, stdio: "ignore" });
    const t = JSON.parse(readFileSync(join(out, "index.json"))).tiles[0];
    assert.ok(t.blocks[6].length > 4, "routes in blocks");
    assert.ok(t.blocks[6].every((b) => b.length === 9), "each with its points' box");
    assert.ok(t.blocks.every((list, i) => i === 6 || list.every((b) => b.length === 5)), "the other themes' without");
    // (tiles.bin: version 4, with them.)
    const bin = encodeTiles([t], 7);
    assert.equal(bin[0], 5);
    assert.deepEqual(decodeTiles(bin)[0].blocks, t.blocks);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
