// SPDX-License-Identifier: AGPL-3.0-only
// intersects(shape, place) (#719): the rows whose shape meets a place, not only those whose
// point is in it. The SQL page's test (js/sql/tables.js meetsPlace), and the map's data
// read with a ring of tiles round the box (js/goblin/index.js query's ring), so a road
// filed in the next tile over is found where it crosses into the box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
globalThis.onmessage = null; // (reader.js is a worker: tables.js's imports need none, but as the other SQL tests)
const { meetsPlace, circleOf } = await import("../js/sql/tables.js");
const { openGoblin } = await import("../js/goblin/index.js");
const { goblin } = await import("./goblin.helper.mjs");

// A square place, as within() has a name's outline: its box, its test, its geometry.
const sq = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] };
const place = circleOf(JSON.stringify(sq));

test("meetsPlace: a line through the place, whatever its point; a line past it, an area round it", () => {
  const line = (...c) => ({ type: "LineString", coordinates: c });
  // (Its ends both outside, its edges crossing: as a bus route through a city from the next one.)
  assert.equal(meetsPlace(line([-1, 0.5], [2, 0.5]), place, JSON.stringify(sq)), true);
  assert.equal(meetsPlace(line([0.5, 0.5], [3, 3]), place, JSON.stringify(sq)), true);
  assert.equal(meetsPlace(line([-1, 2], [2, 2]), place, JSON.stringify(sq)), false);
  // (Its box meets the place's, its line doesn't.)
  assert.equal(meetsPlace(line([-1, 0.5], [0.5, 2]), place, JSON.stringify(sq)), false);
  const round = { type: "Polygon", coordinates: [[[-1, -1], [2, -1], [2, 2], [-1, 2], [-1, -1]]] };
  assert.equal(meetsPlace(round, place, JSON.stringify(sq)), true);
  // A circle, around()'s: a line through it.
  const around = JSON.stringify({ type: "Around", coordinates: [0, 0], metres: 1000 });
  assert.equal(meetsPlace(line([-0.1, 0], [0.1, 0]), circleOf(around), around), true);
  assert.equal(meetsPlace(line([-0.1, 0.1], [0.1, 0.1]), circleOf(around), around), false);
  // A line as the place: a road crossing it.
  const road = JSON.stringify(line([0, -1], [0, 1]));
  assert.equal(meetsPlace(line([-1, 0], [1, 0]), circleOf(road), road), true);
  assert.equal(meetsPlace(line([-1, 2], [1, 2]), circleOf(road), road), false);
  // A collection as the place (collect()'s): its area, or its line.
  const gc = JSON.stringify({ type: "GeometryCollection", geometries: [sq, line([5, -1], [5, 1])] });
  assert.equal(meetsPlace(line([-1, 0.5], [2, 0.5]), circleOf(gc), gc), true);
  assert.equal(meetsPlace(line([4, 0], [6, 0]), circleOf(gc), gc), true);
  assert.equal(meetsPlace(line([4, 2], [6, 2]), circleOf(gc), gc), false);
  assert.equal(circleOf(gc).has([0.5, 0.5]), true);
  assert.equal(circleOf(gc).lines, true, "not its areas' cover alone");
});

// Two zoom-8 tiles side by side; a road filed in the east one (its point there) that runs
// west into the other, and a café in each.
const west = [-81.5625, 43.06889, -80.15625, 44.08758], east = [-80.15625, 43.06889, -78.75, 44.08758];
const road = { t: "w", id: 7, tags: { highway: "primary", name: "Long Road" }, g: { type: "LineString", coordinates: [[-79.0, 43.55], [-79.5, 43.56], [-80.0, 43.55], [-80.45, 43.55]] } };
const cafes = [{ t: "n", id: 1, tags: { amenity: "cafe" }, p: [-80.4, 43.55] }, { t: "n", id: 2, tags: { amenity: "cafe" }, p: [-79.2, 43.5] }];

test("goblin query ring: a road filed in the next tile, found where it crosses into the box", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ring-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify([cafes[0]])));
    writeFileSync(join(dir, "src/tiles/2.json.gz"), gzipSync(JSON.stringify([road, cafes[1]])));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 8, bbox: west, features: 1 }, { tip: 2, zoom: 8, bbox: east, features: 2 }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const g = await openGoblin("base", { fetch: async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    } });
    const ids = (fc) => fc.features.map((f) => f.properties["@type"] + f.properties["@id"]).sort();
    // (A box in the west tile alone, the road through it.)
    const box = [-80.5, 43.5, -80.3, 43.6], filter = () => true;
    assert.deepEqual(ids(await g.query({ bbox: box, filter })), ["node1"], "without: the west tile's alone");
    const fc = await g.query({ bbox: box, filter, ring: true });
    assert.deepEqual(ids(fc), ["node1", "way7"], "with: the road too, not the east tile's café");
    assert.equal(fc.features.find((f) => f.properties["@id"] === 7).geometry.type, "LineString");
    // (boxes, as a place's outline's cover: the same.)
    assert.deepEqual(ids(await g.query({ bbox: box, boxes: [box], filter, ring: true })), ["node1", "way7"]);
    // (A box away from the road: the ring's tile read, nothing of it kept.)
    assert.deepEqual(ids(await g.query({ bbox: [-81.4, 43.1, -81.3, 43.2], filter, ring: true })), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
