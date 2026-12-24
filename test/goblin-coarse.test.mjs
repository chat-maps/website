// A huge shape's coarse outline (#905: goblin-rs themed writes it apart, kind "c", its error
// index.json's coarse.metres): with coarseShapes, a query gives it in the shape's place, its
// error as "@coarse", from the packs and the by-kind copy, and reads no shape; shapesFor
// then reads the shape. Without, as before: the shape, no outline read.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { goblin } from "./goblin.helper.mjs";
const { openGoblin, shapesAnswer } = await import("../js/goblin/index.js");
const { filterFor } = await import("../js/shared/filters.js");

// A lake of 4000 points and a river of 4000 (huge shapes both), and a small pond.
const circle = (x, y, r, n) => Array.from({ length: n + 1 }, (_, i) => [x + r * Math.cos((i % n) / n * 2 * Math.PI), y + 0.5 * r * Math.sin((i % n) / n * 2 * Math.PI)]);
const box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const lake = circle(-80.5, 43.5, 0.2, 4000), river = Array.from({ length: 4000 }, (_, i) => [-81 + i * 0.0002, 43.3 + 0.01 * Math.sin(i / 50)]), pond = circle(-80.4, 43.45, 0.001, 8);
const records = [
  { t: "w", id: 9, tags: { natural: "water", water: "lake", name: "Big Lake" }, p: [-80.5, 43.5], b: box(lake), g: { type: "Polygon", coordinates: [lake] } },
  { t: "w", id: 10, tags: { waterway: "river", name: "Long River" }, p: river[2000], b: box(river), g: { type: "LineString", coordinates: river } },
  { t: "w", id: 11, tags: { natural: "water", water: "lake", name: "Pond" }, p: [-80.4, 43.45], b: box(pond), g: { type: "Polygon", coordinates: [pond] } },
];
const points = (g) => JSON.stringify(g.coordinates).split("],[").length;
// The furthest a point of `pts` is from the nearest of `on`'s (a crude distance, in degrees).
const furthest = (pts, on) => Math.max(...pts.map(([x, y]) => Math.min(...on.map(([a, b]) => Math.hypot(x - a, y - b)))));

test("goblin coarse: a huge shape's coarse outline in its place, from the packs and the copy, then the shape; a line's shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coarse-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const asked = [];
    const fetch = async (url, opts) => {
      asked.push(url.split("?")[0]);
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = filterFor(["rules", [{ natural: "water" }, { waterway: "river" }]]);
    for (const copy of [false, true]) {
      const open = () => openGoblin("base", { fetch, kinds: copy ? 0 : Infinity, choose: !copy });
      const q = { bbox: [-81.5, 43, -80, 44], filter, copy };
      const full = await (await open()).query(q);
      const byName = (fc) => Object.fromEntries(fc.features.map((f) => [f.properties.name, f]));
      const shapes = byName(full);
      assert.equal(points(shapes["Big Lake"].geometry), 4001);
      assert.ok(Object.values(shapes).every((f) => f.properties["@coarse"] === undefined), "without coarseShapes: none");
      const g = await open();
      assert.equal(g.info.coarse, 299, "its error, in metres (0.0026° and the outline's grid)");
      asked.length = 0;
      const fc = await g.query({ ...q, coarseShapes: true });
      // (From the copy: side by side in a file of their own, #989, in one request; of the tile, its head.)
      if (copy) assert.deepEqual(asked, ["base/tiles.pack", "base/kinds.0.pack", "base/outlines.0.pack"]);
      else assert.ok(asked.every((u) => u === "base/tiles.pack"));
      assert.equal(fc.stats.reads.some(([label]) => /\|kb/.test(label)), copy, copy ? "read from the copy" : "from the packs alone");
      const read = fc.stats.reads.filter(([label]) => /\|b\d+$/.test(label)).reduce((n, r) => n + r[1], 0);
      const fullRead = full.stats.reads.filter(([label]) => /\|b\d+$/.test(label)).reduce((n, r) => n + r[1], 0);
      assert.ok(read > 0 && read < fullRead * 0.6, `its outlines read, not its shapes (${read} bytes, the shapes' ${fullRead})`);
      // (The lake's outline and the river's: not a shape too, #948.)
      const labels = (q) => new Set(q.stats.reads.filter(([label]) => /\|b\d+$/.test(label)).map(([label]) => label)).size;
      assert.equal(labels(fc), labels(full), "as many huge reads as without outlines");
      const by = byName(fc);
      // (A line: its outline too, its length the build's "@length", #948: as measure.js
      // gives it, its shape's, not its outline's.)
      const river = by["Long River"], len = (f) => (f.tags || f.properties)["@length"];
      assert.equal(river.properties["@coarse"], 299);
      assert.ok(points(river.geometry) < 1000, `the river's outline: ${points(river.geometry)} points`);
      const { measure, geometryLength } = await import("../js/shared/measure.js");
      const whole = geometryLength(shapes["Long River"].geometry);
      // (The build's from its points before they're put on the grid: within 1e-4 of it.)
      assert.ok(Math.abs(+len(river) - whole) < whole * 1e-4, `its length the shape's (${len(river)} m, ${whole.toFixed(1)})`);
      measure({ features: [river] });
      assert.equal(river.properties._length, +len(river));
      for (const name of ["Big Lake"]) {
        const f = by[name], whole = shapes[name].geometry;
        assert.equal(f.properties["@coarse"], 299, name);
        assert.equal(f.geometry.type, whole.type, name);
        assert.ok(points(f.geometry) < 100, `${name}: ${points(f.geometry)} points`);
        // (Its points the shape's, near enough: within its error, 0.0026° and the grid's.)
        const pts = (g) => (g.type === "Polygon" ? g.coordinates[0] : g.coordinates);
        assert.ok(furthest(pts(f.geometry), pts(whole)) < 0.0003, name);
      }
      assert.equal(by.Pond.properties["@coarse"], undefined, "a shape not huge: its own, no outline");
      const size = (f) => (f.tags || f.properties)["@size"];
      assert.ok(size(shapes["Big Lake"]) > 0 && size(by["Big Lake"]) === size(shapes["Big Lake"]), `its size the build's, the same (${size(by["Big Lake"])})`);
      const waiting = new Map(fc.features.filter((f) => f.properties["@coarse"] !== undefined).map((f) => [`${f.properties["@type"]}/${f.properties["@id"]}`, f]));
      const answer = shapesAnswer(fc.features, waiting, (await g.shapesFor(fc.features)).stats);
      assert.equal(points(by["Big Lake"].geometry), 4001, "shapesFor: the shape whole");
      // (The map's answer, #980: the shapes, no longer waiting, and what reading them read, counted.)
      assert.equal(answer.shapes[`${by["Big Lake"].properties["@type"]}/${by["Big Lake"].properties["@id"]}`], by["Big Lake"].geometry);
      assert.equal(waiting.size, 0);
      assert.ok(answer.stats.reads.some((r) => r[2] && r[1] > 0), "its reads, downloaded");
      assert.equal(points(by["Long River"].geometry), 4000, "shapesFor: the river's too");
      assert.equal(by["Big Lake"].properties["@coarse"], undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
