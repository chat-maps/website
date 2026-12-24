// SPDX-License-Identifier: AGPL-3.0-only
// Features in brief (js/shared/brief.js, #959): sent from the worker as arrays, and what's
// inside each area found from them as from the whole features.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toBrief, fromBrief, briefBuffers, pointFor } from "../js/shared/brief.js";
import inside from "../js/map/plugins/inside/index.js";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (type, id, geometry, tags) => ({ type: "Feature", geometry, properties: { "@type": type, "@id": id, ...tags } });
const things = [
  feature("node", 13000000001, { type: "Point", coordinates: [0.1234567, 0.2] }, { amenity: "toilets", note: "round the back" }),
  feature("way", 2, square(0.3, 0.3, 0.1), { leisure: "pitch", sport: "tennis", surface: "clay" }),
  feature("relation", 3, { type: "MultiPolygon", coordinates: [square(0.5, 0.5, 0.1).coordinates] }, { leisure: "pitch", sport: "tennis" }),
  feature("way", 4, null, { leisure: "pitch" }), // (no shape: no point)
  feature("way", 5, { type: "LineString", coordinates: [[0.6, 0.6], [0.8, 0.8]] }, { leisure: "pitch" }),
];

test("in brief and back: each one's point, id and the tags asked for", () => {
  const b = toBrief(things, ["leisure", "amenity", "sport"]);
  assert.equal(b.n, 4);
  assert.equal(b.tags.length, 3); // (both tennis courts' once)
  // (As the worker sends it: its arrays handed over.)
  const back = fromBrief(structuredClone(b, { transfer: briefBuffers(b) }));
  assert.equal(b.ids.length, 0);
  const whole = things.filter((f) => f.geometry);
  assert.deepEqual(back.map((f) => f.geometry), whole.map((f) => ({ type: "Point", coordinates: pointFor(f.geometry) })));
  assert.deepEqual(back.map((f) => f.properties), whole.map(({ properties: { note, surface, ...p } }) => p));
  assert.deepEqual(fromBrief(toBrief([], ["leisure"])), []);
});

test("what's inside each area: the same from features in brief, for every kind of area", async () => {
  const has = async (layer, found, brief) => {
    const got = [];
    const osm = async (boxes, rules, opts) => (brief ? fromBrief(toBrief(found, opts.brief)) : found);
    await inside.enrich([feature("way", 100, square(0, 0, 1), layer)], { bbox: [0, 0, 1, 1], layer: { tags: layer }, osm, set: (f, k, v) => got.push([k, v]) });
    return got;
  };
  const at = (id, tags) => feature("node", id, { type: "Point", coordinates: [0.5, 0.5] }, tags);
  for (const [layer, found, says] of [
    [{ leisure: "park" }, [...things, at(6, { leisure: "swimming_pool", access: "private" }), at(7, { leisure: "swimming_pool" })], /tennis courts.*pool/],
    [{ shop: "mall" }, [at(8, { shop: "clothes" }), at(9, { amenity: "cafe" })], /clothes shop.*café/],
    [{ leisure: "playground" }, [at(10, { playground: "swing" })], /swings/],
  ]) {
    const whole = await has(layer, found, false);
    assert.match(whole.find(([k]) => k === "inside")[1], says);
    assert.deepEqual(await has(layer, found, true), whole);
  }
});
