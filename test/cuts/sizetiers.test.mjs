// Small areas in blocks of their own (#1242, SPLIT_M2), and areas' coarse twins (AREA_TWINS): a
// query for the bigger ones reads neither, of a build or a region's cut of it, and what each
// reads whole is as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { openGoblin } from "../../js/goblin/index.js";
import { layerFilter } from "../../js/shared/filters.js";
import { folderFetch } from "../goblin.helper.mjs";
import { built, cutter } from "./cut.helper.mjs";

const round = (v) => Math.round(v * 1e7) / 1e7;
const lake = (id, x, y, r, n) => {
  const ring = Array.from({ length: n }, (_, k) => [round(x + r * Math.cos((2 * Math.PI * k) / n)), round(y + r * Math.sin((2 * Math.PI * k) / n))]);
  return { t: "w", id, tags: { natural: "water", name: `Lake ${id}` }, g: { type: "Polygon", coordinates: [[...ring, ring[0]]] } };
};
// 400 ponds (~20 m across), 40 lakes (~2 km), all over the tile.
const records = [];
for (let i = 0; i < 440; i++) records.push(lake(i + 1, -82 + (i % 22) * 0.18, 42 + Math.floor(i / 22) * 0.08, i % 11 ? 1e-4 : 1e-2, i % 11 ? 12 : 200));
const bigIds = records.filter((r) => r.g.coordinates[0].length > 100).map((r) => r.id);
const water = layerFilter({ tags: { natural: "water" } });

test("small areas: left out of a query for bigger ones, of a build and of its cut", async () => {
  const dir = mkdtempSync(join(tmpdir(), "size-tiers-"));
  let c;
  try {
    const kinds = { BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "20000", SPLIT_M2: "10000", AREA_TWINS: "1" };
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records }], { kinds });
    c = await cutter(out);
    const cut = join(dir, "cut"), half = [-82.1, 41.9, -80.1, 43.9];
    await c.cut(half, cut, "--no-names", "--kind-index");
    const all = [-83, 41, -77, 45], asked = {};
    for (const [name, folder] of [["build", out], ["cut", cut]]) {
      assert.equal(JSON.parse(readFileSync(join(folder, "index.json"))).kinds.split, 10000, `${name}: says the size`);
      const g = await openGoblin("base", { fetch: await folderFetch(folder, "base"), kinds: 1, choose: false });
      const q = async (box, o = {}) => (await g.query({ bbox: box, filter: water, ...o })).features;
      const ids = (fs) => fs.map((f) => f.properties["@id"]).sort((a, b) => a - b);
      const whole = await q(all), bigger = await q(all, { coarseShapes: true, minArea: 10000 });
      asked[name] = ids(whole);
      assert.ok(bigger.length > 10);
      assert.deepEqual(ids(bigger), ids(whole).filter((id) => bigIds.includes(id)), `${name}: the bigger ones, all`);
      const shape = new Map(whole.map((f) => [f.properties["@id"], f.geometry]));
      const coarse = bigger.filter((f) => f.properties["@coarse"] !== undefined);
      // (A small cut's blocks are all its root's, which says no twins: coarselines.test.mjs.)
      assert.ok(coarse.length || name === "cut", `${name}: coarse outlines`);
      for (const f of coarse) {
        assert.ok(f.geometry.coordinates[0].length < 100);
        assert.ok(+f.properties["@size"] > 1e6, "its whole shape's size");
      }
      await g.shapesFor(coarse);
      for (const f of coarse) assert.deepEqual(f.geometry, shape.get(f.properties["@id"]), `${name}: then its own shape`);
    }
    assert.equal(asked.build.length, 440);
    assert.ok(asked.cut.length > 150 && asked.cut.length < 300 && asked.cut.every((id) => asked.build.includes(id)));
  } finally {
    await c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
