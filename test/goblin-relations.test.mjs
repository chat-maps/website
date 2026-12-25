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
import { decodeRelationsRoot, relationBlock, codeIn, entryIn, tileOf } from "../js/goblin/relations.js";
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
  // (With index.json's block, three numbers a relation: its block's place + 1, 0 none.)
  assert.deepEqual(entryIn(bytes("0090050004e4c6801400"), 3, 7, true), { value: code(12, 70, 80, 4), block: 0 });
  assert.deepEqual(entryIn(bytes("00e685c00103b7843d0601"), 9, 9, true), { value: code(12, 5, 6, 6), block: 3 });
  assert.deepEqual(entryIn(bytes("00e685c00103b7843d0601"), 9, 1e6, true), { value: code(0, 0, 0, 6), block: 1 });
  assert.equal(entryIn(bytes("00e685c00103b7843d0601"), 9, 10, true), null);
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
const roads = Array.from({ length: 200 }, (_, i) => ({ t: "w", id: 1000 + i, tags: { highway: "residential", name: `Street ${i}` }, g: line([x, y + i * 1e-5], [x + 0.003, y + i * 1e-5]), b: [x, y + i * 1e-5, x + 0.003, y + i * 1e-5] }));

const build = (dir, pieces, { tiles = [[1, 10, TOP, [big]], [2, 12, A, [route, wood, school, ...cafes, ...roads]], [3, 12, B, [route]]], env = {} } = {}) => {
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  for (const [tip, , , recs] of tiles) writeFileSync(join(dir, `src/tiles/${tip}.json.gz`), gzipSync(JSON.stringify(recs)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map(([tip, zoom, bbox, recs]) => ({ tip, zoom, bbox, features: recs.length })) }));
  goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1", ...env }, stdio: "ignore" });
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
      assert.deepEqual(index.relations, { parts: [0], root: index.relations.root, count: 4, blocks: 1, block: true });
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

test("relations.bin: a relation in a theme in blocks, its block alone read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "relations-"));
  try {
    // (60 bus routes across tile A, their theme in blocks of ~100 bytes: many blocks.)
    const routes = Array.from({ length: 60 }, (_, i) => {
      const a = [A[0] + ((i % 10) + 0.5) * (A[2] - A[0]) / 10, A[1] + (Math.floor(i / 10) + 0.5) * (A[3] - A[1]) / 6];
      const b = [a[0] + 1e-4, a[1] + 1e-4];
      return { t: "r", id: 7000 + i, tags: { type: "route", route: "bus", ref: `${i}`, name: `Route ${i} of the many` }, g: line(a, b), b: [...a, ...b], m: [["w", 20000 + i, ""]] };
    });
    for (const pieces of [false, true]) {
      const fetch = build(join(dir, `${pieces}`), pieces, { tiles: [[1, 12, A, routes]], env: { BLOCK: "100" } });
      const index = JSON.parse(readFileSync(join(dir, `${pieces}`, "out/index.json")));
      const tile = Array.isArray(index.tiles) ? index.tiles[0] : null;
      if (tile) assert.ok(tile.blocks?.[6]?.length > 4, `blocks: ${JSON.stringify(tile.blocks)}`);
      for (const r of [routes[0], routes[33], routes[59]]) {
        const fc = await (await openGoblin("base", { fetch })).relation(r.id);
        assert.deepEqual(fc.features.map((f) => f.id), [`relation/${r.id}`]);
        const read = fc.stats.reads.map(([k]) => /\|\d+:6b(\d+)/.exec(k)?.[1]).filter(Boolean);
        assert.equal(read.length, 1, `r${r.id}: blocks ${read}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ways.bin and nodes.bin: every way and node by its id, through pages (#798), in parts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ids-"));
  try {
    // (And a build's from before parts: each one file, `file`, the parts as one.)
    for (const [pieces, whole] of [[false, false], [true, false], [false, true]]) {
      // (Blocks of 4 ids, pages of 3 blocks: the cafés' 300 in 25 pages. Parts of at most
      // 200 bytes: many, each piece in one.)
      const out = join(dir, `${pieces}${whole}`, "out");
      const fetch = build(join(dir, `${pieces}${whole}`), pieces, { env: { IDS_BLOCK: "4", IDS_PAGE: "3", PART_MAX: "200" } });
      let index = JSON.parse(readFileSync(join(out, "index.json")));
      assert.deepEqual(index.nodes, { parts: index.nodes.parts, top: index.nodes.top, pages: 25, count: 300, blocks: 75, block: true });
      assert.ok(index.nodes.parts.length > 5 && index.ways.parts.length > 5, `${index.nodes.parts.length} parts`);
      if (whole) {
        for (const stem of ["nodes", "ways", "relations"]) {
          const { parts, ...rest } = index[stem];
          writeFileSync(join(out, `${stem}.bin`), Buffer.concat(parts.map((_, i) => readFileSync(join(out, `${stem}.${i}.bin`)))));
          parts.forEach((_, i) => rmSync(join(out, `${stem}.${i}.bin`)));
          index[stem] = { file: `${stem}.bin`, ...rest };
        }
        writeFileSync(join(out, "index.json"), JSON.stringify(index));
      }
      assert.equal(index.ways.count, 200);
      const g = await openGoblin("base", { fetch });
      assert.equal(g.hasWays && g.hasNodes, true);
      for (const [type, list] of [["node", cafes], ["way", roads]]) {
        for (const r of list) {
          const fc = await g.byId(type, r.id);
          assert.deepEqual(fc.features.map((f) => f.id), [`${type}/${r.id}`], `${type} ${r.id}`);
          assert.equal(fc.features[0].properties.name, r.tags.name);
        }
        for (const id of [1, list.at(-1).id + 1, 1e12 - 1]) assert.deepEqual((await g.byId(type, id)).features, [], `${type} ${id}`);
      }
      // A café, in poi's pieces where there are several: its piece alone read.
      const tile = Array.isArray(index.tiles) ? index.tiles.find((t) => t.pieces) : null;
      const fc = await (await openGoblin("base", { fetch })).byId("node", cafes[150].id);
      const read = new Set(fc.stats.reads.map(([k]) => /\|\d+:0\.(\d+)/.exec(k)?.[1]).filter(Boolean));
      if (!pieces) assert.ok(tile?.pieces?.length > 1, `pieces: ${tile?.pieces}`);
      if (tile?.pieces?.length > 1) assert.equal(read.size, 1, `pieces read: ${[...read]}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("relations.bin: a build without one says it can't", async () => {
  const fetch = async () => new Response(JSON.stringify({ format: "goblin-14", tiles: [], pack: "tiles.pack" }));
  const g = await openGoblin("base", { fetch });
  assert.equal(g.hasRelations, false);
  await assert.rejects(g.relation(1), /can't look up relations by id/);
});
