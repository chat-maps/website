// SPDX-License-Identifier: AGPL-3.0-only
// Routes blocks by their rows' points (#724, goblin-rs themed): routes along the curve by
// their points, each block with its points' box too (tiles.bin version 3), so a query of
// rows by their points (query's points, the SQL page's pois) skips a block whose rows'
// points miss its box, however far their routes reach, and finds the same rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { encodeTiles, decodeTiles } from "../js/goblin/tilesbin.js";
import { matchRules } from "../js/shared/rules.js";
import { labelPoint } from "../js/shared/measure.js";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { poiRows } = await import("../js/sql/reader.js");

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

test("goblin routes: a points' box on each block, and a query by points reads fewer, finds the same", async () => {
  const dir = mkdtempSync(join(tmpdir(), "routepoints-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 8, bbox: box, features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1", BLOCK: "8192" }, stdio: "ignore" });
    const t = JSON.parse(readFileSync(join(out, "index.json"))).tiles[0];
    assert.ok(t.blocks[6].length > 4, "routes in blocks");
    assert.ok(t.blocks[6].every((b) => b.length === 9), "each with its points' box");
    assert.ok(t.blocks.every((list, i) => i === 6 || list.every((b) => b.length === 5)), "the other themes' without");
    // (tiles.bin: version 3, with them.)
    const bin = encodeTiles([t], 7);
    assert.equal(bin[0], 3);
    assert.deepEqual(decodeTiles(bin)[0].blocks, t.blocks);
    const open = (old = false) => openGoblin("base", { fetch: async (url, opts) => {
      let all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      if (old && url.includes("/index.json")) all = Buffer.from(JSON.stringify({ ...JSON.parse(all), midway: undefined }));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    } });
    const rules = [{ route: "bus" }];
    const inBox = (q) => (r) => r.x / 1e7 >= q[0] && r.x / 1e7 <= q[2] && r.y / 1e7 >= q[1] && r.y / 1e7 <= q[3];
    const rows = (fc, q) => poiRows(fc.features, { rules, fields: ["x", "y", "osm"] }).filter(inBox(q)).map((r) => `${r.osm} ${r.x} ${r.y}`).sort();
    let [all, some, found] = [0, 0, 0];
    for (let k = 0; k < 20; k++) {
      const x = box[0] + rnd() * 1.3, y = box[1] + rnd() * 0.9, q = [x, y, x + 0.05, y + 0.03];
      for (const shapes of [false, true]) {
        const [a, b] = [await (await open()).query({ bbox: q, filter: matchRules(rules), shapes }), await (await open()).query({ bbox: q, filter: matchRules(rules), shapes, points: true })];
        assert.deepEqual(rows(b, q), rows(a, q), `${q}, shapes ${shapes}`);
        found += rows(a, q).length;
        if (!shapes) { all += a.stats.bytes; some += b.stats.bytes; }
      }
    }
    assert.ok(found > 20, `rows found: ${found}`);
    assert.ok(some < all / 2, `by points, fewer bytes: ${some} against ${all}`);
    // (Packs from before #933: their points' boxes are of the lines' middle points, so not used.)
    const q = [box[0] + 0.6, box[1] + 0.4, box[0] + 0.65, box[1] + 0.43], of = async (old, points) => (await (await open(old)).query({ bbox: q, filter: matchRules(rules), shapes: false, points })).stats.bytes;
    assert.equal(await of(true, true), await of(false, false));
    assert.ok(await of(false, true) < await of(true, true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
