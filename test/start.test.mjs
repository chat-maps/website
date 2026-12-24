import test from "node:test";
import assert from "node:assert/strict";
import { startCenter, HOME } from "../js/map/core/start.js";
import { nearOf } from "../worker/index.js";

test("a new map opens at the page's guess (issue #338), else Kitchener-Waterloo", () => {
  assert.deepEqual(startCenter("2.35,48.86"), [2.35, 48.86]);
  assert.deepEqual(startCenter("-123.12,49.28"), [-123.12, 49.28]);
  for (const bad of [undefined, "", "2.35", "a,b", "2.35,48.86,1", "200,10", "10,89"]) assert.deepEqual(startCenter(bad), HOME, bad);
  assert.deepEqual(HOME, [-80.49, 43.45]);
});

test("what the Worker writes, the page reads", () => {
  const at = nearOf({ longitude: "-79.38318", latitude: "43.65323" });
  assert.deepEqual(startCenter(`${at[0]},${at[1]}`), [-79.38, 43.65]);
});
