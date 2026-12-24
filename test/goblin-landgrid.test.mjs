// Land on a coarser grid (#933, goblin-15): lines whose points are cells 4 times as big,
// beside lines on the fine one, as goblin-rs writes them (tools/goblin-rs/src/codec.rs
// coarse_lines_and_back: the same bytes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTile, fromCell, toCell, toCoarse, COARSE, FORMATS } from "../js/goblin/codec.js";
import { openGoblin } from "../js/goblin/index.js";

const bytes = Uint8Array.from(Buffer.from("0006076c616e6475736506666f726573740877617465727761790673747265616d076e61747572616c04747265650301000201020401040603030303000200061b00212100020206000102060702022319011adfe1c903d298f70166000162630064a902160203161b1b04000a02", "hex"));
const at = (x, y) => fromCell(-15000000 + x, 8100001 + y);
const snap = (l) => l.map((p) => fromCell(...toCell(p).map((v) => COARSE * toCoarse(v))));
const big = [at(1, 1), at(203, 2), at(201, 198), at(-2, 197), at(1, 1)], hole = [at(50, 50), at(61, 51), at(59, 62), at(50, 50)];
const stream = [at(5, 5), at(11, 6), at(30, 9)];

test("a big ring on the coarse grid, its small hole on the fine one; and what follows, where it was", () => {
  const [forest, water, tree] = decodeTile(bytes);
  assert.deepEqual(forest.g.coordinates, [snap(big), hole]);
  assert.deepEqual(water.g.coordinates, snap(stream));
  assert.deepEqual(tree.p, at(7, 3));
  // (Its box: its points' as read.)
  const xs = forest.g.coordinates.flat().map((p) => p[0]);
  assert.deepEqual([forest.b[0], forest.b[2]], [Math.min(...xs), Math.max(...xs)]);
  for (const [p, q] of big.map((p, i) => [p, snap(big)[i]])) for (const k of [0, 1]) assert.ok(Math.abs(toCell(p)[k] - toCell(q)[k]) <= 2);
});

test("coarse lines read past, not kept: the next record where it was", () => {
  const [tree, more] = decodeTile(bytes, (tags) => tags.natural === "tree");
  assert.deepEqual([tree.p, more], [at(7, 3), undefined]);
  // (Lazy too, the SQL page's.)
  assert.deepEqual(decodeTile(bytes, null, { lazy: true }).map((r) => [r.tags, r.g]), decodeTile(bytes).map((r) => [r.tags, r.g]));
});

test("a cell's place on the coarse grid: the nearest, halves up, either side of 0", () => {
  assert.deepEqual([-7, -6, -5, -2, -1, 0, 1, 2, 5, 6].map(toCoarse), [-2, -1, -1, 0, 0, 0, 0, 1, 1, 2]);
});

test("both formats open; another doesn't", async () => {
  const open = (format) => openGoblin("x://b", { fetch: async () => new Response(JSON.stringify({ format, tiles: [], pack: "tiles.pack" })) });
  assert.deepEqual(FORMATS, ["goblin-14", "goblin-15"]);
  for (const f of FORMATS) await open(f);
  await assert.rejects(open("goblin-13"), /goblin-14 and goblin-15 only/);
});

test("goblin-rs themed with LAND_GRID=4: land's big rings and waterways on the coarse grid, no more", async () => {
  // (A square ~n cells a side, each corner off the coarse grid.)
  const sq = (x, y, n) => [at(x + 1, y + 1), at(x + n + 2, y + 2), at(x + n + 1, y + n + 5), at(x + 2, y + n + 1), at(x + 1, y + 1)];
  const poly = (...rings) => ({ type: "Polygon", coordinates: rings });
  const way = (id, tags, g) => ({ t: "w", id, tags, g });
  // (A huge one, its shape apart: 5,000 points round a circle.)
  const round = Array.from({ length: 5000 }, (_, i) => at(5000 + Math.round(4000 * Math.cos((i * Math.PI) / 2500)), 5000 + Math.round(4000 * Math.sin((i * Math.PI) / 2500))));
  round.push(round[0]);
  const records = [
    way(1, { landuse: "forest" }, poly(sq(0, 0, 200), sq(50, 50, 20))),
    way(2, { landuse: "grass" }, poly(sq(300, 0, 20))),
    way(3, { waterway: "stream" }, { type: "LineString", coordinates: stream }),
    way(4, { barrier: "hedge" }, { type: "LineString", coordinates: stream }),
    way(5, { landuse: "industrial", power: "plant" }, poly(sq(600, 0, 200))),
    way(6, { highway: "residential" }, { type: "LineString", coordinates: stream }),
    { ...way(7, { natural: "wood" }, poly(round)), p: at(5000, 5000), b: [...at(1000, 1000), ...at(9000, 9000)] }, // (as the build has one so big)
    way(8, { natural: "tree_row" }, { type: "LineString", coordinates: stream }),
  ];
  const { themedFetch } = await import("./goblin.helper.mjs");
  const { rmSync } = await import("node:fs");
  const read = async (env) => {
    const { dir, fetch } = await themedFetch([{ tip: 1, zoom: 0, bbox: [-180, -85.05113, 180, 85.05113], records }], env);
    try {
      const g = await openGoblin("x:/", { fetch: (u, o) => fetch(String(u).replace("x://", "/"), o) });
      const { features } = await g.query({ bbox: [-85, 30, -75, 60], filter: () => true });
      const out = new Map(features.map((f) => [+String(f.id).replace(/\D/g, ""), f.geometry.coordinates]));
      return { out, format: JSON.parse(await (await fetch("/index.json")).text()).format };
    } finally { rmSync(dir, { recursive: true }); }
  };
  const [fine, coarse] = [await read({}), await read({ LAND_GRID: "4" })];
  assert.deepEqual([fine.format, coarse.format], ["goblin-14", "goblin-15"]);
  assert.deepEqual([...fine.out.keys()].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  const own = (id) => records[id - 1].g.coordinates;
  for (const r of records) assert.deepEqual(fine.out.get(r.id), r.g.coordinates, `${r.id}, fine`);
  assert.deepEqual(coarse.out.get(1), [snap(own(1)[0]), own(1)[1]]);
  assert.deepEqual(coarse.out.get(3), snap(own(3)));
  assert.deepEqual(coarse.out.get(7), [snap(own(7)[0])]);
  for (const id of [2, 4, 5, 6, 8]) assert.deepEqual(coarse.out.get(id), own(id), `${id}: the fine grid`);
});
