// The name index's areas (tools/goblin/areas.mjs, #346): a goblin's world cut until each part
// holds at most so many features, the cuts along the emptiest lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { splitAreas, areaOf } from "../tools/goblin/areas.mjs";

// A z12 tile 0.1° square, its south-west corner at (x, y), with f features.
const tile = (x, y, f, zoom = 12) => ({ zoom, bbox: [x, y, x + 0.1, y + 0.1], features: f });
// A row of tiles along the equator from 0° to 3°: a city at 0.5° and another at 2.5°, a
// town at 1.5° between them, and villages everywhere else.
const row = () => Array.from({ length: 30 }, (_, i) => {
  const x = +(i * 0.1).toFixed(1);
  return tile(x, 0, x === 0.5 || x === 2.5 ? 1000 : x === 1.5 ? 60 : 10);
});

test("areas: a cut between two cities goes past villages, not through the town between them", () => {
  const areas = splitAreas(row(), { cap: 1500 });
  assert.equal(areas.length, 2);
  const cut = areas[0].box[2];
  assert.equal(areas[1].box[0], cut);
  assert.ok(cut > 0.6 && cut < 2.5, `cut at ${cut}: between the cities`);
  assert.ok(Math.abs(cut - 1.55) > 0.15, `cut at ${cut}: not by the town at 1.5–1.6`);
});

test("areas: every tile in exactly one area, none over the cap, the same each time", () => {
  const tiles = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 20; j++) tiles.push(tile(-80 + i * 0.1, 43 + j * 0.1, ((i * 7 + j * 13) % 17) * 10 + (i === 12 && j === 9 ? 5000 : 0)));
  tiles.push(tile(-80, 43, 3, 8)); // a low tile: not counted
  const areas = splitAreas(tiles, { cap: 20000 });
  assert.ok(areas.length > 2);
  for (const t of tiles.filter((t) => t.zoom >= 10)) {
    const p = [(t.bbox[0] + t.bbox[2]) / 2, (t.bbox[1] + t.bbox[3]) / 2];
    assert.equal(areas.filter(({ box: [w, s, e, n] }) => p[0] >= w && p[0] < e && p[1] >= s && p[1] < n).length, 1);
  }
  assert.ok(areas.every((a) => a.features <= 20000));
  assert.equal(areas.reduce((n, a) => n + a.features, 0), tiles.filter((t) => t.zoom >= 10).reduce((n, t) => n + t.features, 0));
  assert.deepEqual(splitAreas(tiles, { cap: 20000 }), areas);
});

test("areas: tiles all at one longitude, in a wide part: cut across the other way", () => {
  const column = Array.from({ length: 20 }, (_, j) => tile(10, j * 0.1, 100));
  const areas = splitAreas(column, { cap: 600 });
  assert.ok(areas.length >= 4 && areas.every((a) => a.features <= 600));
  assert.ok(areas.every((a) => a.box[0] === -180 && a.box[2] === 180), "cut by latitude only");
});

test("areas: one tile over the cap is an area of its own; the world's edges belong to an area", () => {
  const areas = splitAreas([tile(10, 10, 500), tile(20, 10, 5)], { cap: 100 });
  assert.equal(areas.length, 2);
  assert.deepEqual(areas.map((a) => a.features), [500, 5]);
  const world = [{ box: [-180, -90, 0, 90] }, { box: [0, -90, 180, 90] }];
  assert.equal(areaOf(world, [180, 90]), 1);
  assert.equal(areaOf(world, [0, 0]), 1);
  assert.equal(areaOf(world, [-180, -90]), 0);
});

test("areas: the command writes them, and fails on a bad CAP or no sidecar", () => {
  const dir = mkdtempSync(join(tmpdir(), "areas-"));
  writeFileSync(join(dir, "index.json"), JSON.stringify({ tiles: row() }));
  const out = join(dir, "areas.json");
  const ok = spawnSync(process.execPath, ["tools/goblin/areas.mjs", dir, out], { env: { ...process.env, CAP: "1500" }, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^2 areas/);
  assert.notEqual(spawnSync(process.execPath, ["tools/goblin/areas.mjs", dir], { env: { ...process.env, CAP: "lots" } }).status, 0);
  assert.notEqual(spawnSync(process.execPath, ["tools/goblin/areas.mjs"]).status, 0);
});
