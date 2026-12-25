// SPDX-License-Identifier: AGPL-3.0-only
// A region's cut has head columns (#1057), as the live build does: of its own tiles, under the
// build's numbers for them, made from the heads it has. Queries on it read them, not the heads,
// and find what the build does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { openGoblin } from "../js/goblin/index.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { layerFilter } from "../js/shared/filters.js";
import { cutRegion, folderFetch } from "../tools/goblin/region.mjs";
import { goblin, goblinRs } from "./goblin.helper.mjs";

const ids = (fc) => fc.features.map((f) => f.id).sort();
const filterOf = (tags) => layerFilter({ tags });

// Its tiles: 8 by 8, at zoom 12.
const tileBox = (i) => boxOf(12, 1128 + (i % 8), 1488 + Math.floor(i / 8));
// The tiles from a to b's box, less a bit each side: they alone.
const span = (a, b, e = 0.01) => { const [w, , , n] = tileBox(a), [, s2, e2] = tileBox(b); return [w + e, s2 + e, e2 - e, n - e]; };
const region = span(18, 45);

// Cafés in all tiles, a surface in every third, a brand in one. And a lake
// of 4000 points, a huge shape, over two of them.
function build(dir) {
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  const tiles = [];
  for (let i = 0; i < 64; i++) {
    const bbox = tileBox(i), [x, y] = bbox, tip = i + 1;
    const p = (j) => [x + 0.004 + (j % 9) * 0.009, y + 0.004 + Math.floor(j / 9) * 0.009];
    const rs = Array.from({ length: 40 }, (_, j) => ({ t: "n", id: 1000 * tip + j, tags: { amenity: "cafe", name: `Cafe ${tip} ${j}` }, p: p(j) }));
    if (i % 3 === 0) rs.push({ t: "n", id: 1000 * tip + 90, tags: { highway: "crossing", surface: "gravel" }, p: p(3) });
    if (i === 27) rs.push({ t: "n", id: 1000 * tip + 91, tags: { shop: "bakery", brand: "Bun" }, p: p(4) });
    if (i === 27) {
      const ring = Array.from({ length: 4001 }, (_, k) => { const a = ((k % 4000) / 4000) * 2 * Math.PI; return [bbox[2] + 0.05 * Math.cos(a), y + 0.03 + 0.02 * Math.sin(a)]; });
      rs.push({ t: "w", id: 9, tags: { natural: "water", name: "Lake" }, p: [x + 0.08, y + 0.03], g: { type: "Polygon", coordinates: [ring] } });
    }
    writeFileSync(join(dir, `src/tiles/${tip}.json.gz`), gzipSync(JSON.stringify(rs)));
    tiles.push({ tip, zoom: 12, bbox, features: rs.length });
  }
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
  const out = join(dir, "out");
  goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
  goblin(["columns", out, out], { stdio: "ignore" });
  return out;
}

test("region: a cut's head columns, of its tiles by the build's numbers, read as the build's are", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-columns-"));
  try {
    const out = build(dir);
    // (As pipeline.sh leaves a build: its tiles' list and its pack's parts in files of their own.)
    execFileSync("node", [new URL("../tools/goblin/tilesbin.mjs", import.meta.url).pathname, out], { stdio: ["ignore", "ignore", "pipe"] });
    assert.ok(!Array.isArray(JSON.parse(readFileSync(join(out, "index.json"))).tiles), "the tiles in tiles.bin");
    const cut = join(dir, "cut");
    const go = () => folderFetch(out, "base").then((fetch) => cutRegion("base", region, cut, { fetch, places: null, boundaries: null, goblinRs: goblinRs() }));
    const r = await go();
    assert.ok(r.tiles < 64 && r.columnBytes > 0);
    const index = JSON.parse(readFileSync(join(cut, "index.json"))), { files } = JSON.parse(readFileSync(join(cut, "region.json")));
    for (const { file, parts } of Object.values(index.columns.pieces)) {
      for (const f of [file, ...parts.map((_, i) => file.replace("pieces.bin", `${i}.pack`))]) assert.ok(existsSync(join(cut, f)) && files[f], f);
    }
    assert.ok(!readdirSync(cut).some((f) => f.endsWith(".tmp")), "nothing left over");
    const asked = [], from = await folderFetch(cut, "cut");
    const open = (o) => openGoblin("cut", { fetch: (u, init) => { asked.push(String(u)); return from(u, init); }, ...o });
    const all = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    for (const bbox of [region, span(27, 36), span(27, 27, 0.02)]) {
      for (const tags of [{ surface: "gravel" }, { brand: "Bun" }, { natural: "water" }, { amenity: "cafe" }, { amenity: "pub" }]) {
        const q = { bbox, filter: filterOf(tags) }, what = `${JSON.stringify(tags)} ${bbox}`;
        const want = await all.query(q), got = await (await open()).query(q), plain = await (await open({ columns: Infinity })).query(q);
        assert.deepEqual(ids(got), ids(want), what);
        assert.deepEqual(got.features, plain.features, what);
      }
    }
    assert.ok(ids(await all.query({ bbox: region, filter: filterOf({ natural: "water" }) })).length === 1, "the lake");
    // By them: a tag no tile of the region has, with no tile read.
    asked.length = 0;
    await (await open()).query({ bbox: region, filter: filterOf({ amenity: "pub" }) });
    assert.ok(asked.some((u) => u.includes("columns.")) && !asked.some((u) => /tiles\.\d+\.pack/.test(u)), asked.join(" "));
    // Its counts: the region's tiles', none exact.
    const counts = async (g) => (await g.counts({ key: "surface", bbox: region })).map(({ tip, entries, counts }) => [tip, entries, counts]);
    assert.deepEqual(await counts(await open()), await counts(all));
    // Again, over itself: the same.
    const before = readFileSync(join(cut, "columns.0.pack"));
    await go();
    assert.deepEqual(readFileSync(join(cut, "columns.0.pack")), before);
    assert.deepEqual(JSON.parse(readFileSync(join(cut, "index.json"))).columns, index.columns);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: no head columns without goblin-rs, or of a build with none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-columns-none-"));
  try {
    const out = build(dir);
    const columnsOf = async (name, opts) => {
      await cutRegion("base", region, join(dir, name), { fetch: await folderFetch(out, "base"), places: null, boundaries: null, ...opts });
      return JSON.parse(readFileSync(join(dir, name, "index.json"))).columns;
    };
    assert.equal(await columnsOf("a", {}), undefined);
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    delete index.columns;
    writeFileSync(join(out, "index.json"), JSON.stringify(index));
    assert.equal(await columnsOf("b", { goblinRs: goblinRs() }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
