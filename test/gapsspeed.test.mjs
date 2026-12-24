// SPDX-License-Identifier: AGPL-3.0-only
// Loose ends of many names (js/map/core/gaps.js): each feature looked at a few times, not
// once for every name there is (#960: 10,000 trails, 3 s).
import { test } from "node:test";
import assert from "node:assert/strict";
import { looseEnds } from "../js/map/core/gaps.js";

test("looseEnds looks at each feature a few times, however many names", () => {
  let reads = 0;
  const names = 300;
  const features = Array.from({ length: names }, (_, i) => ({
    properties: { "@type": "way", "@id": i, get name() { reads++; return `Trail ${i}`; } },
    geometry: { type: "LineString", coordinates: [[i, 0], [i, 1], [i, 2]] },
  }));
  const loose = looseEnds(features);
  assert.equal(loose.size, names);
  assert.deepEqual([...loose.get("Trail 7")], ["7,0", "7,2"]);
  assert.ok(reads <= 10 * names, `${reads} reads of ${names} names`);
});
