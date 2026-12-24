import { test } from "node:test";
import assert from "node:assert/strict";
import { steepShare, shading, STEEP_SHARE } from "../js/map/core/relief.js";

const box = [0, 0, 0.1, 0.1];
const m = (deg) => deg * 111000; // about, for slopes on made-up ground

test("steep share: flat ground none, a steep slope all, a ridge through part of the box a part", async () => {
  assert.equal(await steepShare(async () => 300, box), 0);
  assert.equal(await steepShare(async ([x]) => 0.3 * m(x), box), 1); // 30% grade everywhere
  assert.equal(await steepShare(async ([x]) => 0.05 * m(x), box), 0); // 5%: gentle, like Toronto down to the lake
  const ridge = await steepShare(async ([x]) => (x < 0.025 ? 0.3 * m(x) : 0.3 * m(0.025)), box);
  assert.ok(ridge > 0.15 && ridge < 0.35, `ridge ${ridge}`);
});

test("steep share: spots without heights don't count; none at all is unknown", async () => {
  assert.equal(await steepShare(async ([x]) => (x < 0.05 ? NaN : 0.3 * m(x)), box), 1);
  assert.equal(await steepShare(async () => null, box), null);
});

test("shading: the map's own choice, else on from the steep share", () => {
  assert.equal(shading(undefined, STEEP_SHARE), true);
  assert.equal(shading(undefined, STEEP_SHARE / 2), false);
  assert.equal(shading(undefined, null), false);
  assert.equal(shading(false, 0.9), false);
  assert.equal(shading(true, 0), true);
});
