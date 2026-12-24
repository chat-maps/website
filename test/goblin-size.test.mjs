// A huge shape's area as the build's "@size" tag (#856: tools/goblin-rs/src/themed.rs
// size_tag), in the packs and in the by-kind copy, so pois' size_m2 (js/sql/reader.js
// sizeOf) is the same before its shape is read and after. A line's has none.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
globalThis.postMessage = () => {};
const { openGoblin } = await import("../js/goblin/index.js");
const { sizeOf, poiChunk } = await import("../js/sql/reader.js");
const { geometryArea } = await import("../js/map/core/measure.js");
const { filterFor } = await import("../js/map/core/filters.js");

// A lake of 4000 points and a river of 4000 (huge shapes both), a small pond, and a lake
// mapped as a line.
const circle = (x, y, r, n) => Array.from({ length: n + 1 }, (_, i) => [x + r * Math.cos((i % n) / n * 2 * Math.PI), y + 0.5 * r * Math.sin((i % n) / n * 2 * Math.PI)]);
const box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const lake = circle(-80.5, 43.5, 0.2, 4000), river = Array.from({ length: 4000 }, (_, i) => [-81 + i * 0.0002, 43.3 + 0.01 * Math.sin(i / 50)]), pond = circle(-80.4, 43.45, 0.001, 8);
const records = [
  { t: "w", id: 9, tags: { natural: "water", water: "lake", name: "Big Lake" }, p: [-80.5, 43.5], b: box(lake), g: { type: "Polygon", coordinates: [lake] } },
  { t: "w", id: 10, tags: { waterway: "river", name: "Long River" }, p: river[2000], b: box(river), g: { type: "LineString", coordinates: river } },
  { t: "w", id: 11, tags: { natural: "water", water: "lake", name: "Pond" }, p: [-80.4, 43.45], b: box(pond), g: { type: "Polygon", coordinates: [pond] } },
  { t: "w", id: 12, tags: { natural: "water", water: "lake", name: "Line Lake" }, p: [-80.3, 43.4], b: [-80.31, 43.39, -80.29, 43.41], g: { type: "LineString", coordinates: [[-80.31, 43.39], [-80.29, 43.41]] } },
];

test("goblin size: a huge shape's area in the packs and the copy, the same before its shape is read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "size-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = filterFor(["rules", [{ natural: "water" }, { waterway: "river" }]]);
    for (const copy of [false, true]) {
      const g = await openGoblin("base", { fetch, kinds: copy ? 0 : Infinity, choose: !copy });
      const r = await g.query({ bbox: [-81.5, 43, -80, 44], filter, points: true, shapes: true, later: true, tagsApart: true, copy });
      assert.equal(r.stats.reads.some(([label]) => /\|kb/.test(label)), copy, copy ? "read from the copy" : "from the packs alone");
      const by = Object.fromEntries(r.features.map((f) => [f.tags.name, f]));
      assert.deepEqual(Object.keys(by).sort(), ["Big Lake", "Line Lake", "Long River", "Pond"]);
      const big = by["Big Lake"];
      assert.ok(big.properties["@later"], "the lake's shape is read apart");
      assert.ok(big.tags["@size"], `its area as a tag (${copy ? "the copy" : "the packs"})`);
      assert.equal(by["Long River"].tags["@size"], undefined, "a line's: none");
      assert.equal(by.Pond.tags["@size"], undefined, "a shape not huge: none, its own shape there");
      const before = sizeOf(big);
      await g.shapesFor([big, by["Long River"]]);
      assert.equal(big.geometry.coordinates[0].length, 4001, "the whole shape, read");
      assert.equal(sizeOf(big), before, "size_m2 the same after");
      const real = geometryArea(big.geometry);
      assert.ok(Math.abs(real - before) / real < 1e-4, `the shape's area, near enough (${before} vs ${real})`);
      // (Not in pois' tags.)
      const chunk = poiChunk([big], { fields: ["tags"] });
      assert.ok(!new TextDecoder().decode(chunk.cols.tags.bytes).includes("@size"));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
