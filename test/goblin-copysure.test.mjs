// A big box's query the by-kind copy holds every theme for: read from the copy, the box's
// tiles not listed to choose it (#869, js/goblin/index.js copySure), nor their columns; but
// listed for a relation whose shape is its members', which are in them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { filterFor } from "../js/shared/filters.js";
import { tileBounds, bboxFromBox } from "../js/gob/mercator.js";
import { goblin } from "./goblin.helper.mjs";

// 900 z12 tiles of cafés and buildings, a few museums among them, and a site of two paths.
const tiles = [];
let id = 1;
for (let c = 0; c < 30; c++) for (let r = 0; r < 30; r++) {
  const bbox = bboxFromBox(tileBounds(12, 1120 + c, 1480 + r)).map((v) => +v.toFixed(5));
  const [x, y] = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
  const sq = (dx) => ({ type: "Polygon", coordinates: [[[x + dx, y], [x + dx + 0.001, y], [x + dx + 0.001, y + 0.001], [x + dx, y + 0.001], [x + dx, y]]] });
  const recs = [{ t: "n", id: id++, tags: { amenity: "cafe", name: `Café ${id}` }, p: [x, y] }, { t: "w", id: id++, tags: { building: "yes" }, g: sq(0) }];
  if (r === 15 && c % 10 === 0) recs.push({ t: "n", id: id++, tags: { tourism: "museum", name: `Museum ${c}` }, p: [x, y + 0.002] });
  if (r === 15 && c === 15) {
    const ways = [id++, id++];
    ways.forEach((w, i) => recs.push({ t: "w", id: w, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[x + 0.002 * (i + 1), y], [x + 0.002 * (i + 1), y + 0.001]] } }));
    // (And a site of that site, its shape its members' members'.)
    recs.push({ t: "r", id: 8, tags: { type: "site", amenity: "theatre", name: "A Site's" }, p: [x + 0.003, y + 0.0005], b: [x + 0.002, y, x + 0.005, y + 0.001], m: [["r", 7, ""]] });
    recs.push({ t: "r", id: 7, tags: { type: "site", amenity: "arts_centre", name: "A Site" }, p: [x + 0.003, y + 0.0005], b: [x + 0.002, y, x + 0.005, y + 0.001], m: ways.map((w) => ["w", w, ""]) });
  }
  tiles.push({ tip: tiles.length + 1, zoom: 12, bbox, recs });
}

test("goblin copy: a query it holds all of, the box's tiles not listed, but for a relation's members", async () => {
  const dir = mkdtempSync(join(tmpdir(), "copysure-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.gz`), gzipSync(JSON.stringify(t.recs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map(({ tip, zoom, bbox, recs }) => ({ tip, zoom, bbox, features: recs.length })) }));
    const out = join(dir, "out"), env = { ...process.env, JOBS: "1" };
    goblin(["themed", join(dir, "src"), out], { env, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env, stdio: "ignore" });
    execFileSync("node", [new URL("../tools/goblin/tilesbin.mjs", import.meta.url).pathname, out], { stdio: "ignore" });
    const asked = new Set();
    const fetch = async (url, opts) => {
      const file = url.slice("base/".length).split("?")[0];
      asked.add(file);
      const all = readFileSync(join(out, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const bbox = [-82, 42, -78, 47];
    const run = async (tags, longList, q = {}) => {
      const g = await openGoblin("base", { fetch, longList });
      asked.clear();
      const fc = await g.query({ bbox, filter: filterFor(["rules", [tags]]), ...q });
      const first = [...asked].filter((f) => /^(tiles|columns)\./.test(f));
      if (q.later) await g.shapesFor(fc.features);
      return { fc, tiles: first, features: fc.features.map((f) => JSON.stringify(f)).sort() };
    };
    const museum = { tourism: "museum" }, site = { amenity: "arts_centre" };
    const was = await run(museum, Infinity), now = await run(museum, 0);
    assert.ok(was.tiles.length > 0, "listed, to compare");
    assert.deepEqual(now.tiles, [], "not listed");
    assert.equal(now.features.length, 3);
    assert.deepEqual(now.features, was.features);
    // The site: its shape its two paths', from the tiles, at once or when asked for.
    for (const q of [{}, { later: true }]) {
      const a = await run(site, Infinity, q), b = await run(site, 0, q);
      assert.match(b.features[0], /"geometry":\{"type":"(Multi|Geometry)/);
      assert.deepEqual(b.features, a.features);
      if (q.later) assert.deepEqual(b.tiles, [], "listed only for its shape");
    }
    // Its members looked for in the tiles its box meets, not all 900 of the query's.
    for (const tags of [site, { amenity: "theatre" }]) {
      const { fc } = await run(tags, 0);
      const read = new Set(fc.stats.reads.map(([k]) => /\|(\d+)\D/.exec(k)?.[1]).filter(Boolean));
      assert.equal(fc.features[0].geometry.type, "MultiLineString");
      assert.ok(read.size >= 1 && read.size <= 4, `${read.size} tiles read`);
    }
    // Buildings, not the copy's: from the tiles.
    assert.deepEqual((await run({ building: "yes" }, 0)).features.length, 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
