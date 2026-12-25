// A region's cut with the by-kind copy (#1060): its blocks that meet the region, from the
// build's list for cuts (kinds.cut.bin), kept where the build has them, and trees made over
// them (goblin-rs kindscut). Kind queries on the cut read the copy and find what the build does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { openGoblin } from "../js/goblin/index.js";
import { layerFilter } from "../js/shared/filters.js";
import { cutRegion, folderFetch } from "../tools/goblin/region.mjs";
import { goblin, goblinRs } from "./goblin.helper.mjs";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const records = [];
for (let i = 0; i < 900; i++) {
  const x = -82 + (i % 30) * 0.2, y = 42 + Math.floor(i / 30) * 0.15;
  records.push({ t: "w", id: i + 1, tags: { leisure: "park", name: `Park ${i}`, ...(i % 7 === 0 && { access: "private" }) }, g: square(x, y, [0.001, 0.02, 0.3][i % 3]) });
  records.push({ t: "n", id: i + 1, tags: { amenity: ["cafe", "cafe", "library", "bench"][i % 4], name: `Place ${i}` }, p: [x + 0.0005, y + 0.0005] });
  if (i % 50 === 0) records.push({ t: "n", id: 5000 + i, tags: { amenity: "observatory" }, p: [x + 0.01, y + 0.01] });
}
const ids = (fc) => fc.features.map((f) => f.id).sort();

test("region: a cut's by-kind copy, the region's blocks only, read as the build's is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-copy-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-83, 41, -75, 47], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5" }, stdio: "ignore" });
    execFileSync("node", [new URL("../tools/goblin/kindspieces.mjs", import.meta.url).pathname, out], { stdio: "ignore" });
    const region = [-80.5, 43.0, -79.0, 44.0];
    const cut = join(dir, "cut");
    const r = await cutRegion("base", region, cut, { fetch: await folderFetch(out, "base"), places: null, boundaries: null, goblinRs: goblinRs() });
    assert.ok(r.copy && r.copy.blocks > 0, "a copy");
    const index = JSON.parse(readFileSync(join(cut, "index.json")));
    assert.deepEqual(index.kinds, { version: 3, root: "kinds.root.bin" });
    assert.ok(!existsSync(join(cut, "kinds.cut.in.json")), "its input gone");
    const all = await openGoblin("base", { fetch: await folderFetch(out, "base") });
    const part = await openGoblin("cut", { fetch: await folderFetch(cut, "cut") });
    const cases = [
      { bbox: region, filter: layerFilter({ tags: { amenity: "cafe" } }) },
      { bbox: region, filter: layerFilter({ tags: { amenity: "observatory" } }) },
      { bbox: [-80.2, 43.2, -79.6, 43.7], filter: layerFilter({ tags: { leisure: "park" } }) },
      { bbox: region, filter: layerFilter({ tags: { leisure: "park", access: "private" } }) },
    ];
    for (const q of cases) {
      const a = await all.query(q), b = await part.query(q);
      assert.ok(b.stats.kinds, "the cut reads its copy");
      assert.ok(ids(b).length > 0);
      assert.deepEqual(ids(b), ids(a), JSON.stringify(q.bbox));
    }
    // Biggest first (#1058): by the cut's copy, as the build's in the region, not null.
    globalThis.onmessage ??= null; // (reader.js is a worker: it sets its own)
    globalThis.postMessage ??= () => {};
    const { sizeOf } = await import("../js/sql/reader.js");
    for (const q of [{ bbox: region, filter: layerFilter({ tags: { leisure: "park" } }) }, { bbox: [-90, 30, -80.2, 43.6], filter: layerFilter({ tags: { leisure: "park" } }) }]) {
      const inRegion = { ...q, bbox: [Math.max(q.bbox[0], region[0]), Math.max(q.bbox[1], region[1]), Math.min(q.bbox[2], region[2]), Math.min(q.bbox[3], region[3])], points: true };
      const walk = await part.biggest({ ...q, points: true }, sizeOf);
      assert.ok(walk, "a walk on the cut");
      const want = (await all.query(inRegion)).features.map((f) => [sizeOf(f), f.id]).sort((x, y) => y[0] - x[0]).slice(0, 5);
      const got = (await walk.next(5)).features.map((f) => [sizeOf(f), f.id]);
      assert.deepEqual(got.map(([n]) => n), want.map(([n]) => n), "the same sizes, biggest first");
    }
    assert.deepEqual((await (await part.biggest({ bbox: [0, 0, 1, 1], filter: layerFilter({ tags: { leisure: "park" } }) }, sizeOf)).next(5)).features, [], "outside the region");
    // (Its blocks are the build's: the cut's copy reads the region's alone.)
    const fullBlocks = JSON.parse(readFileSync(join(out, "kinds.json"))).refs.length;
    assert.ok(r.copy.blocks < 900 && fullBlocks > 0);
    // A rerun reads its blocks from the disk.
    let asked = 0;
    const build = await folderFetch(out, "base");
    const r2 = await cutRegion("base", region, cut, { fetch: async (u, init) => { if (/kinds\.\d+\.pack/.test(u)) asked++; return build(u, init); }, places: null, boundaries: null, goblinRs: goblinRs() });
    assert.equal(r2.copy.blocks, r.copy.blocks);
    assert.equal(asked, 0, "no block read again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
