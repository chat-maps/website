// Play (play.html, js/play/): a program's link, its rows and what map() draws of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { packed, unpacked } from "../js/play/link.js";
import { rowsOf } from "../js/play/sql.js";
import { featuresOf, boxOf, boxRound } from "../js/play/shapes.js";
import { PROGRAMS } from "../js/play/programs.js";

test("a program in a link comes back as it was; a damaged, huge or newer one says so", async () => {
  for (const { code } of PROGRAMS) assert.equal(await unpacked(await packed(code)), code);
  await assert.rejects(unpacked("1.%%%"), /damaged/);
  await assert.rejects(unpacked((await packed(PROGRAMS[0].code)).slice(0, 60)), /damaged/);
  await assert.rejects(unpacked("2.abc"), /newer/);
  await assert.rejects(unpacked(await packed("a".repeat(5_000_000))), /damaged/);
});
test("the programs it comes with are JavaScript", () => {
  const Program = (async () => {}).constructor;
  for (const { code, name } of PROGRAMS) assert.doesNotThrow(() => new Program(`'use strict'; ${code}`), name);
});
test("rows are objects, their shapes and tags read; other text as it is", () => {
  assert.deepEqual(rowsOf({ columns: ["name", "geom", "tags"], rows: [["{a", '{"type":"Point","coordinates":[1,2]}', '{"shop":"yes"}'], [null, 3, ""]] }),
    [{ name: "{a", geom: { type: "Point", coordinates: [1, 2] }, tags: { shop: "yes" } }, { name: null, geom: 3, tags: "" }]);
});
test("map(): rows, one row or a shape; a row's own colour over the map's; what isn't a shape left out", () => {
  const at = { type: "Point", coordinates: [1, 2] }, road = { type: "LineString", coordinates: [[0, 0], [3, 4]] };
  const { features } = featuresOf([{ geom: at, shape: road, color: "red" }, { name: "none" }, null, 5, { other: at }], { color: "blue", width: 3 });
  assert.deepEqual(features.map((f) => [f.properties.row, f.geometry, f.properties.color, f.properties.width]), [[0, road, "red", 3], [4, at, "blue", 3]]);
  assert.equal(featuresOf(at).features.length, 1);
  assert.equal(featuresOf(undefined).features.length, 0);
  assert.deepEqual(boxOf([at, road]), [0, 0, 3, 4]);
  assert.equal(boxOf([]), null);
  const [w, s, e, n] = boxRound({ coordinates: [10, 60] }, 1000);
  assert.ok(Math.abs((n - s) * 111320 - 2000) < 1 && Math.abs((e - w) - 2 * (n - s)) < 1e-4);
});
