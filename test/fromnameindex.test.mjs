import { test } from "node:test";
import assert from "node:assert/strict";
import { fromNameIndex } from "../js/map/core/data.js";

const bk = { type: "Feature", properties: { name: "Burger King", amenity: "fast_food" }, geometry: { type: "Point", coordinates: [-80.5, 43.4] } };

test("a maybe-name the name index has none of isn't looked for in the tiles", async () => {
  const got = await fromNameIndex("bus routes", async () => [], { maybe: true });
  assert.deepEqual(got, { found: 0, layer: null, scanTiles: false });
});

test("a name that surely is one, the index has none of: the tiles are looked in", async () => {
  assert.equal((await fromNameIndex("ixpress", async () => [])).scanTiles, true);
});

test("the index failing: the tiles are looked in, maybe or not", async () => {
  const errs = [];
  const got = await fromNameIndex("bus routes", async () => { throw new Error("HTTP 500"); }, { maybe: true, onError: (e) => errs.push(e.message) });
  assert.equal(got.scanTiles, true);
  assert.deepEqual(errs, ["HTTP 500"]);
});

test("the index's matches make the layer; a maybe keeps only what it's most of the name of", async () => {
  const sign = { ...bk, properties: { name: "Search Ski Areas, Lifts, and Runs Stuie's Slope", tourism: "information" } };
  const got = await fromNameIndex("burger king", async () => [bk], { maybe: true });
  assert.equal(got.found, 1);
  assert.equal(got.scanTiles, false);
  assert.ok(got.layer);
  assert.deepEqual(await fromNameIndex("ski areas", async () => [sign], { maybe: true }), { found: 0, layer: null, scanTiles: false });
});
