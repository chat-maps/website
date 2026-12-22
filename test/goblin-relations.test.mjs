// A relation by its id, anywhere (#685): relations.bin, written by goblin-rs themed
// (relindex.rs), read by js/goblin/relations.js and js/goblin/index.js relation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { decodeRelationsRoot, relationBlock, codeIn, tileOf } from "../js/goblin/relations.js";
import { tileBounds, bboxFromBox } from "../js/gob/mercator.js";
import { goblin } from "./goblin.helper.mjs";

const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
const code = (zoom, col, row, theme) => (zoom + 16 * (col + 2 ** zoom * row)) * 8 + theme;

test("relations.bin: goblin-rs's blocks (relindex.rs's test: the same bytes)", () => {
  // r3 in z2/1/1 (poi), r7 in z12/70/80 (land); r9 in z12/5/6 (routes), r1000000 in z0 (routes).
  assert.equal(codeIn(bytes("00900504e4c68014"), 3, 3), code(2, 1, 1, 0));
  assert.equal(codeIn(bytes("00900504e4c68014"), 3, 7), code(12, 70, 80, 4));
  assert.equal(codeIn(bytes("00900504e4c68014"), 3, 5), null);
  assert.equal(codeIn(bytes("00e685c001b7843d06"), 9, 1e6), code(0, 0, 0, 6));
  assert.equal(codeIn(bytes("00e685c001b7843d06"), 9, 1e6 + 1), null);
  assert.deepEqual(tileOf(code(12, 70, 80, 4)), { zoom: 12, col: 70, row: 80, theme: 4 });
  assert.deepEqual(tileOf(code(12, 4095, 4095, 6)), { zoom: 12, col: 4095, row: 4095, theme: 6 });
  // A root: 2 blocks, first ids 3 and 9, 20 and 30 bytes long, after a root of 10.
  const root = decodeRelationsRoot(bytes("020314061e"), 10);
  assert.deepEqual(root, { firsts: [3, 9], starts: [10, 30], lengths: [20, 30] });
  assert.deepEqual([2, 3, 8, 9, 1e12].map((id) => relationBlock(root.firsts, id)), [-1, 0, 0, 1, 1]);
});

// Two z12 tiles side by side near Waterloo, and a z10 tile over them.
const box = (z, c, r) => bboxFromBox(tileBounds(z, c, r)).map((v) => +v.toFixed(5));
const A = box(12, 1131, 1497), B = box(12, 1132, 1497), TOP = box(10, 282, 374);
const mid = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const line = (a, b) => ({ type: "LineString", coordinates: [a, b] });
// A bus route across both tiles (GeoDesk keeps it in each), a wood, a school and many cafés.
const route = { t: "r", id: 5001, tags: { type: "route", route: "bus", ref: "7" }, g: line(mid(A), mid(B)), b: [mid(A)[0], mid(A)[1], mid(B)[0], mid(B)[1]], m: [["w", 11, ""], ["n", 12, "stop"]] };
const [x, y] = mid(A), sq = (d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const wood = { t: "r", id: 42, tags: { type: "multipolygon", natural: "wood" }, g: { type: "Polygon", coordinates: [sq(0.004)] }, b: [x, y, x + 0.004, y + 0.004], m: [["w", 13, "outer"]] };
const school = { t: "r", id: 77, tags: { type: "multipolygon", amenity: "school", name: "A School" }, g: { type: "Polygon", coordinates: [sq(0.002)] }, b: [x, y, x + 0.002, y + 0.002], m: [["w", 14, "outer"]] };
const big = { t: "r", id: 9_000_000_001, tags: { type: "boundary", boundary: "administrative", admin_level: "8", name: "Town" }, g: { type: "Polygon", coordinates: [[[TOP[0] + 0.1, TOP[1] + 0.1], [TOP[2] - 0.1, TOP[1] + 0.1], [TOP[2] - 0.1, TOP[3] - 0.1], [TOP[0] + 0.1, TOP[1] + 0.1]]] }, b: [TOP[0] + 0.1, TOP[1] + 0.1, TOP[2] - 0.1, TOP[3] - 0.1], m: [["w", 15, "outer"]] };
const cafes = Array.from({ length: 300 }, (_, i) => ({ t: "n", id: 100 + i, tags: { amenity: "cafe", name: `Café ${i}` }, p: [x + (i % 20) * 1e-4, y + Math.floor(i / 20) * 1e-4] }));
// The route's way and stop (members, #798: ways.bin, nodes.bin), and a bench of no relation.
const member = { t: "w", id: 11, tags: { highway: "primary" }, g: line(mid(A), [x + 0.001, y]), b: [x, y, x + 0.001, y], pa: [5001] };
const stop = { t: "n", id: 12, tags: { highway: "bus_stop", public_transport: "platform" }, p: [x + 0.0005, y], pa: [5001] };
const bench = { t: "n", id: 13, tags: { amenity: "bench" }, p: [x + 0.0006, y] };
const roads = Array.from({ length: 200 }, (_, i) => ({ t: "w", id: 1000 + i, tags: { highway: "residential", name: `Street ${i}` }, g: line([x, y + i * 1e-5], [x + 0.003, y + i * 1e-5]), b: [x, y + i * 1e-5, x + 0.003, y + i * 1e-5] }));

const build = (dir, pieces, env = {}, extra = [], columns = false) => {
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  const tiles = [[1, 10, TOP, [big]], [2, 12, A, [route, wood, school, member, stop, bench, ...cafes, ...roads, ...extra]], [3, 12, B, [route]]];
  for (const [tip, , , recs] of tiles) writeFileSync(join(dir, `src/tiles/${tip}.json.gz`), gzipSync(JSON.stringify(recs)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map(([tip, zoom, bbox, recs]) => ({ tip, zoom, bbox, features: recs.length })) }));
  goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1", ...env }, stdio: "ignore" });
  // (Its head columns, as a build has, before tiles.bin, as tools/goblin/pipeline.sh.)
  if (columns) goblin(["columns", join(dir, "out"), join(dir, "out")], { stdio: "ignore" });
  if (pieces) execFileSync("node", [new URL("../tools/goblin/tilesbin.mjs", import.meta.url).pathname, join(dir, "out")], { stdio: "ignore" });
  const fetch = async (url, opts) => {
    const all = readFileSync(join(dir, "out", url.slice("base".length).split("?")[0]));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  return fetch;
};

test("relations.bin: each relation by its id, its tile's own theme alone read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relations-"));
  try {
    for (const pieces of [false, true]) {
      const fetch = build(join(dir, `${pieces}`), pieces);
      const index = JSON.parse(readFileSync(join(dir, `${pieces}`, "out/index.json")));
      assert.deepEqual(index.relations, { file: "relations.bin", root: index.relations.root, count: 4, blocks: 1 });
      assert.equal(Array.isArray(index.tiles), !pieces);
      const g = await openGoblin("base", { fetch });
      assert.equal(g.hasRelations, true);
      for (const [r, theme] of [[route, "6"], [wood, "4"], [school, "0"], [big, "6"]]) {
        const fc = await g.relation(r.id, { members: true });
        assert.deepEqual(fc.features.map((f) => f.id), [`relation/${r.id}`], `r${r.id}`);
        const f = fc.features[0];
        assert.equal(f.properties.type, r.tags.type);
        assert.deepEqual(f.properties["@members"], r.m);
        assert.equal(f.geometry.type, r.g.type);
        // (Of the tile's themes, its own: poi's in pieces, its key "<tip>:0.<piece>".)
        const themes = new Set(fc.stats.reads.map(([k]) => /\|\d+:([\d.]+)/.exec(k)?.[1]).filter(Boolean).map((t) => t.split(".")[0]));
        assert.deepEqual([...themes], [theme], `r${r.id}: ${[...themes]}`);
      }
      // The route: in z12's A, not the z10 tile over it.
      const reads = (await (await openGoblin("base", { fetch })).relation(route.id)).stats.reads.map(([k]) => k);
      assert.ok(reads.some((k) => /\|[23]h/.test(k)) && !reads.some((k) => /\|1h/.test(k)), `${reads}`);
      for (const id of [1, 43, 5000, 5002, 1e13]) assert.deepEqual((await g.relation(id)).features, [], `r${id}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ways.bin, nodes.bin: a notable way or node by its id (#798): in poi, land or routes, or a member", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ids-"));
  try {
    for (const pieces of [false, true]) {
      const fetch = build(join(dir, `${pieces}`), pieces);
      const index = JSON.parse(readFileSync(join(dir, `${pieces}`, "out/index.json")));
      // (Ways: the member alone, not the streets. Nodes: the stop, the cafés, the bench.)
      assert.deepEqual([index.ways.count, index.nodes.count], [1, 302]);
      const g = await openGoblin("base", { fetch });
      assert.equal(g.hasWays && g.hasNodes, true);
      for (const [type, id] of [["way", 11], ["node", 12], ["node", 13], ["node", 100], ["node", 399], ["node", 250]]) {
        assert.deepEqual((await g.byId(type, id)).features.map((f) => f.id), [`${type}/${id}`], `${type} ${id}`);
      }
      // (A street of no relation: not notable, not found. Nor an id no feature has.)
      for (const [type, id] of [["way", 1000], ["way", 12], ["node", 11], ["node", 99]]) assert.deepEqual((await g.byId(type, id)).features, [], `${type} ${id}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ways.bin: a way in a theme in blocks, its block alone read (#798, #724)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ids-blocks-"));
  try {
    // (Many member roads, of a long route: the roads theme in many small blocks.)
    const many = Array.from({ length: 600 }, (_, i) => ({ t: "w", id: 20000 + i, tags: { highway: "secondary", name: `Road ${i}`, ref: `R${i * 7919 % 1000}` }, g: line([x + (i % 30) * 1e-4, y + Math.floor(i / 30) * 1e-4], [x + (i % 30) * 1e-4 + 5e-5, y + Math.floor(i / 30) * 1e-4]), pa: [5001] }));
    for (const pieces of [false, true]) {
      const fetch = build(join(dir, `${pieces}`), pieces, { BLOCK: "2048" }, many, true);
      const g = await openGoblin("base", { fetch });
      for (const id of [20000, 20299, 20599]) {
        const fc = await g.byId("way", id);
        assert.deepEqual(fc.features.map((f) => f.id), [`way/${id}`]);
        const units = fc.stats.reads.map(([k]) => /\|\d+:(\d+b\d+|\d+)$/.exec(k)?.[1]).filter(Boolean);
        assert.equal(units.length, 1, `w${id}: ${units}`);
        assert.match(units[0], /^5b\d+$/);
        // (Nor the tile's head: the unit's known, and its theme's from the columns.)
        assert.ok(!fc.stats.reads.some(([k]) => /\|\d+h$/.test(k)), `w${id}: ${fc.stats.reads.map(([k]) => k)}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("relations.bin: a build without one says it can't", async () => {
  const fetch = async () => new Response(JSON.stringify({ format: "goblin-13", tiles: [], pack: "tiles.pack" }));
  const g = await openGoblin("base", { fetch });
  assert.equal(g.hasRelations, false);
  await assert.rejects(g.relation(1), /can't look up relations by id/);
});
