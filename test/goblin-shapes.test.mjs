// Huge shapes (goblin-rs themed: a feature's shape too big to keep in its theme, kept
// apart after the tile's themes): neighbours read in one request (#537).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";
import { openGoblin, keepOnly } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";
import { folderFetch } from "../tools/goblin/region.mjs";

test("goblin: a tile's huge shapes are read together, not one request each", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shapes-"));
  try {
    // Ten railways of 3000 points each (wiggling, so simplifying keeps them huge).
    const [w, s, e, n] = boxOf(6, 17, 23);
    const rs = [];
    for (let k = 0; k < 10; k++) {
      const y = s + (k + 0.5) * (n - s) / 10;
      const line = Array.from({ length: 3000 }, (_, i) => [w + (i + 0.5) * (e - w) / 3000, y + (i % 2) * 0.01]);
      rs.push({ t: "w", id: k + 1, tags: { railway: "rail", name: `Line ${k + 1}` }, p: line[1500], g: { type: "LineString", coordinates: line } });
    }
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [w, s, e, n], features: rs.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    assert.ok(JSON.parse(readFileSync(join(out, "index.json"))).tiles[0].big > 0, "the railways' shapes are huge");
    let asked = 0;
    const fetch = async (url, opts) => {
      const file = url.slice("base".length).split("?")[0], all = readFileSync(join(out, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      if (m && file !== "/index.json") asked++;
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch });
    const fc = await g.query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail" });
    assert.equal(fc.features.length, 10);
    for (const f of fc.features) assert.ok(f.geometry.coordinates.length > 1000, `${f.id}: its shape`);
    // Its head, its themes, its shapes: not a request a shape.
    assert.ok(asked <= 3, `${asked} requests`);
    // Not wanted (shapes: false): not read, each its point.
    asked = 0;
    const none = await (await openGoblin("base", { fetch })).query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail", shapes: false });
    assert.deepEqual(none.features.map((f) => f.id).sort(), fc.features.map((f) => f.id).sort());
    for (const f of none.features) assert.equal(f.geometry.type, "Point", f.id);
    assert.ok(asked <= 2, `${asked} requests`);
    // More than the cache keeps: held till they're used, not read again one at a time (now,
    // or by shapesFor). (Read early beside the themes, then lost: once more, together.)
    asked = 0;
    const small = await (await openGoblin("base", { fetch, cacheSize: 4 })).query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail" });
    assert.deepEqual(small.features, fc.features);
    assert.ok(asked <= 4, `${asked} requests`);
    const gl = await openGoblin("base", { fetch, cacheSize: 4 });
    const left = await gl.query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail", later: true });
    asked = 0;
    await gl.shapesFor(left.features);
    assert.deepEqual(left.features.map((f) => f.geometry), fc.features.map((f) => f.geometry));
    assert.ok(asked <= 1, `${asked} requests`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A huge shape whose box meets the query's but whose coarse outline (#905) doesn't reach
// it (#955: one across the antimeridian, its box the world's width): not kept, nor its
// shape read. One the box crosses: whole.
test("goblin: a huge shape whose box meets the query's but whose outline doesn't: not kept, nor read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shapes-"));
  try {
    const n = 4000;
    // A thin lake from corner to corner of the tile.
    const side = Array.from({ length: n / 2 }, (_, i) => [-82 + (3 * i) / (n / 2), 42 + (3 * i) / (n / 2) + 0.0001 * Math.sin(i)]);
    const thin = [...side, ...side.map(([x, y]) => [x + 0.01, y]).reverse(), side[0]];
    const lakes = [{ t: "w", id: 20, tags: { natural: "water", name: "Thin" }, p: thin[n / 4], b: [-82, 42, -78.99, 45], g: { type: "Polygon", coordinates: [thin] } }];
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(lakes)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: lakes.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const g = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    const water = (t) => t.natural === "water";
    // (The top left corner: the lake runs bottom left to top right.)
    const miss = await g.query({ bbox: [-81.8, 44.7, -81.7, 44.8], filter: water });
    assert.equal(miss.features.length, 0, "its outline misses the box");
    assert.equal(miss.stats.far, 1);
    // (A build opened afresh: nothing of the other query's in its cache.)
    const hit = await (await openGoblin("base", { fetch: await folderFetch(out, "base") })).query({ bbox: [-80.6, 43.3, -80.4, 43.5], filter: water });
    assert.equal(hit.features.length, 1, "its outline crosses the box");
    assert.equal(hit.features[0].geometry.coordinates[0].length, n + 1, "whole");
    assert.ok(miss.stats.bytes < hit.stats.bytes / 2, `${miss.stats.bytes} bytes read, not ${hit.stats.bytes}: not its shape`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goblin: what's dropped from a long list of results, in place (#1010)", () => {
  // (Longer than a call's arguments can be, in Node or a browser's worker.)
  const list = Array.from({ length: 500000 }, (_, i) => i), same = list;
  keepOnly(list, (i) => i % 1000 !== 7);
  assert.equal(list, same);
  assert.equal(list.length, 499500);
  assert.deepEqual(list.slice(5, 9), [5, 6, 8, 9]);
  assert.equal(list.at(-1), 499999);
  keepOnly(list, () => false);
  assert.deepEqual(list, []);
});
