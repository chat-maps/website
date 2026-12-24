// SPDX-License-Identifier: AGPL-3.0-only
// What's inside many areas (js/map/plugins/inside) is found a slice at a time, the page's
// own work between (#959: Ontario's parks, a second's freeze), and is what contentsOf finds.
import { test } from "node:test";
import assert from "node:assert/strict";
import inside, { contentsOf, describe, kindFor } from "../js/map/plugins/inside/index.js";

const layer = { tags: { leisure: "park" } };
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const parks = Array.from({ length: 40000 }, (_, i) => ({ geometry: square(i % 200, Math.floor(i / 200), 0.5), properties: { "@id": i } }));
// (Half of them in a park, half between.)
const things = Array.from({ length: 80000 }, (_, i) => ({ geometry: { type: "Point", coordinates: [(i % 400) / 2 + 0.25, Math.floor(i / 400) + 0.25] }, properties: { "@id": 1e6 + i, ...(i % 3 ? { amenity: "toilets" } : { leisure: "playground" }) } }));

test("enrich finds what contentsOf does, letting other work run between", async () => {
  const got = new Map();
  let turns = 0, on = true;
  const tick = () => { turns++; if (on) setImmediate(tick); };
  const osm = async () => { setImmediate(tick); return things; };
  const { stats } = await inside.enrich(parks, { bbox: [0, 0, 200, 200], layer, osm, set: (f, name, v) => { if (name === "inside") got.set(f, v); } });
  on = false;
  assert.ok(turns >= 2, `${turns} turns`);
  assert.equal(stats.inside, things.length);
  const want = contentsOf(parks, things, kindFor(layer));
  assert.equal(want.size, parks.length);
  assert.ok([...want.values()].some((t) => t.length));
  for (const [f, t] of want) assert.equal(got.get(f), t.length ? describe(t) : undefined);
});

test("enrich stops between slices once its layer is no longer wanted", async () => {
  const stop = new AbortController();
  const osm = async () => { stop.abort(); return things; };
  await assert.rejects(inside.enrich(parks, { bbox: [0, 0, 200, 200], layer, osm, set() {}, signal: stop.signal }), { name: "AbortError" });
});
