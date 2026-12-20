// A region's cut of a build (#592, tools/goblin/region.mjs): what a box needs, read like
// the build, with a query's box cut to the region's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { openNames } from "../js/goblin/names.js";
import { cutRegion, cutNames, folderFetch, merge } from "../tools/goblin/region.mjs";
import { goblin, goblinRs } from "./goblin.helper.mjs";

// Parks in two tiles: one in the region, one far from it.
const parks = (id, lon, lat) => Array.from({ length: 200 }, (_, i) => {
  const x = lon + (i % 20) * 0.005, y = lat + Math.floor(i / 20) * 0.005;
  return { t: "w", id: id + i, tags: { leisure: "park", name: `Park ${id + i}` }, p: [x + 0.001, y + 0.001], b: [x, y, x + 0.002, y + 0.002], g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] } };
});
const ids = (fc) => fc.features.map((f) => f.id).sort();

test("region: merge makes ranges that overlap or touch one", () => {
  assert.deepEqual(merge([[10, 5], [0, 4], [4, 2], [12, 10], [30, 1]]), [[0, 6], [10, 12], [30, 1]]);
});

test("region: a cut answers as the build in its box, reads nothing outside it, and cuts a query's box to it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const near = parks(1, -80.55, 43.35), far = parks(1001, 10.05, 50.05);
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(near)));
    writeFileSync(join(dir, "src/tiles/2.json.gz"), gzipSync(JSON.stringify(far)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [
      { tip: 1, zoom: 12, bbox: [-80.6, 43.3, -80.4, 43.5], features: near.length },
      { tip: 2, zoom: 12, bbox: [10, 50, 10.2, 50.2], features: far.length },
    ] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    const region = [-80.6, 43.3, -80.4, 43.5];
    // A place index: its pointer, and its file, copied whole.
    mkdirSync(join(dir, "out/places"));
    writeFileSync(join(dir, "out/places/latest.json"), JSON.stringify({ url: "base/places/places-1.bin", source: "osm" }));
    writeFileSync(join(dir, "out/places/places-1.bin"), "the place index");
    const r = await cutRegion("base", region, join(dir, "cut"), { fetch: build, places: "base/places/latest.json", boundaries: null });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "cut/places/latest.json"))), { url: "places-1.bin", source: "osm" });
    assert.equal(readFileSync(join(dir, "cut/places/places-1.bin"), "utf8"), "the place index");
    assert.equal(r.tiles, 1);
    const kept = JSON.parse(readFileSync(join(dir, "cut/region.json")));
    assert.deepEqual(kept.bbox, region);
    assert.deepEqual(kept.files["places/places-1.bin"], [[0, 15]]);
    const full = Object.keys(kept.files).filter((f) => !f.startsWith("places/")).reduce((n, f) => n + statSync(join(dir, "out", f)).size, 0);
    assert.ok(r.bytes - 15 < full * 0.75, `${r.bytes} of ${full} bytes kept`);

    const whole = await openGoblin("base", { fetch: build });
    // (folderFetch answers a range the cut hasn't with an error, not its holes' zeros.)
    const cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    assert.deepEqual(cut.extent, region);
    assert.deepEqual(cut.info.region.bbox, region);
    const park = { filter: (t) => t.leisure === "park" };
    const inside = [-80.56, 43.34, -80.5, 43.37];
    assert.deepEqual(ids(await cut.query({ bbox: inside, ...park })), ids(await whole.query({ bbox: inside, ...park })));
    assert.equal((await cut.query({ bbox: region, ...park })).features.length, near.length);
    // A box that's past the region too: only the region's part.
    assert.deepEqual(ids(await cut.query({ bbox: [-90, 40, 20, 60], ...park })), ids(await whole.query({ bbox: region, ...park })));
    assert.equal((await whole.query({ bbox: [10, 50, 10.2, 50.2], ...park })).features.length, far.length);
    assert.equal((await cut.query({ bbox: [10, 50, 10.2, 50.2], ...park })).features.length, 0);
    assert.deepEqual(ids(await cut.query({ boxes: [inside, [10, 50, 10.2, 50.2]], bbox: [-90, 40, 20, 60], ...park })), ids(await whole.query({ boxes: [inside], bbox: inside, ...park })));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("region: a cut's own name index, its towns in the provinces the box meets (not those it misses, which the cut hasn't)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-names-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // A low tile with two provinces (huge shapes): one round the region, one far from it.
    const province = (id, lon, name) => {
      const ring = [];
      for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([lon + 0.6 * Math.cos(a), 43.5 + 0.4 * Math.sin(a)]); }
      ring.push(ring[0]);
      return { t: "r", id, tags: { boundary: "administrative", admin_level: "4", name }, p: [lon, 43.5], b: [lon - 0.6, 43.1, lon + 0.6, 43.9], g: { type: "Polygon", coordinates: [ring] } };
    };
    const rs = [province(1, -80.5, "Near Province"), province(2, -72.5, "Far Province"),
      { t: "n", id: 10, tags: { place: "town", name: "Midton" }, p: [-80.6, 43.5] },
      { t: "n", id: 11, tags: { place: "town", name: "Distantville" }, p: [-72.5, 43.5] },
      ...parks(100, -80.55, 43.45).slice(0, 20)];
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -71, 45], features: rs.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const region = [-80.7, 43.4, -80.4, 43.6];
    const cut = join(dir, "cut");
    await cutRegion("base", region, cut, { fetch: await folderFetch(join(dir, "out"), "base"), places: null, boundaries: null });
    cutNames(cut, region, { bin: goblinRs() });
    const names = await folderFetch(join(cut, "names"), "names://x");
    const ix = await openNames("names://x", { fetch: async (u, init) => (String(u).startsWith("file:") ? new Response(readFileSync(new URL(u))) : names(u, init)) });
    const towns = (await ix.search("towns", "", { area: "", maxBlocks: 1e9 })).rows;
    // (Distantville, outside the box in a tile it meets, is kept, but not in a province the box misses.)
    assert.deepEqual(towns.map((t) => [t.name, t.region]), [["Midton", "Near Province"], ["Distantville", ""]]);
    const parksFound = (await ix.search("names", "park 10", { maxBlocks: 1e9 })).rows.map((r) => r.name);
    assert.ok(parksFound.includes("Park 100"), parksFound.join(", "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
