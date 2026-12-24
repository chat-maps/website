// SPDX-License-Identifier: AGPL-3.0-only
// What each thing is in (js/map/plugins/within), looked up by map cells (#959): the same
// area as trying every one in order, the smallest first, whatever cells it covers. And a
// big layer's plugins (js/map/plugins/index.js) leave the page a turn between them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mallsOf, containersOf } from "../js/map/plugins/within/index.js";
import { enrichLayer } from "../js/map/plugins/index.js";
import { inArea } from "../js/shared/area.js";

let seed = 9;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
// Round 0, 0, so cells either side of it; from far smaller than a cell to many cells wide.
const square = () => { const d = 0.01 + rnd() ** 4 * 5, x = rnd() * 8 - 4, y = rnd() * 8 - 4; return { size: d, geometry: { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } }; };
const areas = (tags) => Array.from({ length: 300 }, (_, i) => ({ ...square(), properties: { "@type": "way", "@id": i, name: `A${i}`, ...tags } }));
const things = Array.from({ length: 3000 }, (_, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: [rnd() * 10 - 5, rnd() * 10 - 5] }, properties: { "@type": "node", "@id": 1000 + i } }));
const smallest = (all, t) => all.filter((a) => inArea(t.geometry.coordinates, [a.geometry])).sort((a, b) => a.size - b.size)[0]?.properties.name;

for (const [name, find, tags] of [["mallsOf", mallsOf, { shop: "mall" }], ["containersOf", containersOf, { leisure: "park" }]]) {
  test(`${name}: the smallest area each thing is in`, () => {
    const all = areas(tags), got = find(things, all);
    assert.ok(got.size > 500, `${got.size} found`);
    for (const t of things) assert.equal(got.get(t)?.name, smallest(all, t));
  });
}

test("a big layer's plugins leave the page a turn; a small one's needn't", async () => {
  let turns = 0;
  const tick = setInterval(() => turns++, 0);
  const layer = { tags: { amenity: "bench" }, style: {} };
  await enrichLayer(things, layer, { bbox: [-5, -5, 5, 5], osm: async () => [] });
  clearInterval(tick);
  assert.ok(turns >= 1, `${turns} turns`);
});
