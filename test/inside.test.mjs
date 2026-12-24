// What's inside an area, gathered onto it (js/map/plugins/inside): a park's
// playground, toilets and pitches; a playground's equipment. Issue #6.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields, fieldsFor } from "../js/map/plugins/index.js";
import { layerSummary } from "../js/map/core/layerbar.js";
import { matchRules } from "../js/map/core/rules.js";
import { kindFor, pitchName, describe } from "../js/map/plugins/inside/index.js";

let id = 0;
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (geometry, tags) => ({ type: "Feature", geometry, properties: { "@type": "way", "@id": ++id, ...tags } });
const point = (x, y, tags) => feature({ type: "Point", coordinates: [x, y] }, tags);

// A fake GOB: the things in the box that match the rules.
const osmOf = (all) => async (box, rules) => {
  if (Array.isArray(box[0])) return [...new Set((await Promise.all(box.map((b) => osmOf(all)(b, rules)))).flat())];
  const [w, s, e, n] = box;
  const t = matchRules(rules);
  return all.filter((f) => t(f.properties)).filter((f) => {
    const [x, y] = f.geometry.type === "Point" ? f.geometry.coordinates : f.geometry.coordinates[0][0];
    return x >= w && x <= e && y >= s && y <= n;
  });
};
async function panel(layer, features, others) {
  const r = await enrichLayer(features, layer, { bbox: [0, 0, 1, 1], osm: osmOf([...features, ...others]) });
  const fields = fitFields(r.fields, r.features);
  return { r, s: layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields }) };
}

test("which layers: parks and playgrounds", () => {
  assert.equal(kindFor({ tags: { leisure: "park" } }).match.leisure, "park");
  assert.equal(kindFor({ tags: { leisure: "playground" } }).match.leisure, "playground");
  assert.equal(kindFor({ tags: { leisure: ["park", "garden"] } }), null);
  assert.equal(kindFor({ tags: { amenity: "restaurant" } }), null);
  assert.deepEqual(fieldsFor({ tags: { amenity: "restaurant" } }).filter((f) => f.plugin === "inside"), []);
});

test("pitches by sport, in words", () => {
  assert.equal(pitchName({ sport: "tennis" }), "tennis court");
  assert.equal(pitchName({ sport: "soccer" }), "soccer field");
  assert.equal(pitchName({ sport: "basketball;tennis" }), "basketball court");
  assert.equal(pitchName({ sport: "table_tennis" }), "ping pong table");
  assert.equal(pitchName({}), "pitch");
  assert.equal(describe([{ name: "playground" }, { name: "tennis court", count: true }, { name: "tennis court", count: true }, { name: "toilets" }]), "playground · 2 tennis courts · toilets");
});

test("parks: what's inside each, as a fact and a breakdown", async () => {
  const victoria = feature(square(0.1, 0.1, 0.2), { name: "Victoria Park", leisure: "park" });
  const small = feature(square(0.5, 0.5, 0.1), { name: "Small Green", leisure: "park" });
  const dot = point(0.8, 0.8, { name: "Point Park", leisure: "park" }); // a point: nothing can be inside it
  const others = [
    feature(square(0.12, 0.12, 0.02), { leisure: "pitch", sport: "tennis" }),
    feature(square(0.15, 0.12, 0.02), { leisure: "pitch", sport: "tennis" }),
    point(0.2, 0.25, { amenity: "toilets" }),
    feature(square(0.25, 0.25, 0.02), { leisure: "playground" }),
    point(0.55, 0.55, { leisure: "playground" }),
    point(0.9, 0.9, { amenity: "toilets" }), // in no park
    point(0.2, 0.2, { amenity: "cafe" }), // not something it looks for
  ];
  const { r, s } = await panel({ tags: { leisure: "park" } }, [victoria, small, dot], others);
  assert.equal(victoria.properties["_inside.inside"], "playground · toilets · 2 tennis courts", "the table's order: a playground first");
  assert.equal(victoria.properties["_inside.has"], "playground;toilets;tennis court");
  assert.equal(small.properties["_inside.inside"], "playground");
  assert.equal(dot.properties["_inside.inside"], undefined);
  assert.equal(r.stats.inside, 5, "looked for only around the parks: not the toilets off at 0.9");
  const vic = s.items.find((i) => i.name === "Victoria Park");
  assert.equal(vic.facts[0], "playground · toilets · 2 tennis courts");
  assert.deepEqual(s.breakdowns[0].counts.map((c) => `${c.n} ${c.label}`), ["2 Playground", "1 Tennis court", "1 Toilets", "1 nothing mapped inside"]);
});

test("playgrounds: their equipment, not each other", async () => {
  const pg = feature(square(0.1, 0.1, 0.2), { name: "Forsythia Playground", leisure: "playground" });
  const inner = feature(square(0.15, 0.15, 0.05), { name: "Toddler Area", leisure: "playground" });
  const others = [point(0.12, 0.12, { playground: "swing" }), point(0.13, 0.13, { playground: "swing" }), point(0.25, 0.25, { playground: "slide" }), point(0.28, 0.12, { playground: "splash_pad" })];
  await panel({ tags: { leisure: "playground" } }, [pg, inner], others);
  assert.equal(pg.properties["_inside.inside"], "swings · slide · splash pad");
  assert.equal(inner.properties["_inside.inside"], undefined, "the bigger playground isn't inside it, nor itself");
});

test("no osm query (tests, files): left alone", async () => {
  const park = feature(square(0.1, 0.1, 0.2), { name: "P", leisure: "park" });
  const r = await enrichLayer([park], { tags: { leisure: "park" } }, { bbox: [0, 0, 1, 1] });
  assert.equal(park.properties["_inside.inside"], undefined);
  assert.ok(r.fields.some((f) => f.key === "inside.has"));
});

test("a park's contents in words aren't a filter: its \"has\" is", async () => {
  // (In words, "inside" only ever offered "has a value", the same as "has" not "nothing mapped inside".)
  const park = feature(square(0.1, 0.1, 0.2), { name: "P", leisure: "park" });
  const r = await enrichLayer([park], { tags: { leisure: "park" } }, { bbox: [0, 0, 1, 1] });
  assert.equal(r.fields.find((f) => f.key === "inside.inside").filter, false);
  assert.notEqual(r.fields.find((f) => f.key === "inside.has").filter, false);
});

test("fixed classes filter too: a lift's base or mid-mountain", async () => {
  const { filterTest } = await import("../js/map/core/where.js");
  const lifts = (await import("../js/map/plugins/lifts/index.js")).default;
  const base = { ...lifts.fields.base, key: "lifts.base", prop: "_lifts.base" };
  const only = (value) => filterTest([{ field: base.key, op: "in", value: [value] }], [base]);
  assert.equal(only(true)({ "_lifts.base": true }), true);
  assert.equal(only(false)({ "_lifts.base": true }), false);
  assert.equal(only(false)({ "_lifts.base": false }), true);
});

test("what's inside a mall: how many shops and the commonest kinds, then food and the rest (#156)", async () => {
  const mall = feature(square(0, 0, 0.01), { shop: "mall", name: "Fairview Park" });
  const shops = [..."ccc"].map(() => point(0.005, 0.005, { shop: "clothes" })).concat([point(0.005, 0.005, { shop: "shoes" }), point(0.005, 0.005, { shop: "chemist" })]);
  const food = [point(0.005, 0.005, { amenity: "fast_food" }), point(0.005, 0.005, { amenity: "fast_food" }), point(0.005, 0.005, { amenity: "atm" })];
  const { r, s } = await panel({ tags: { shop: "mall" } }, [mall], [...shops, ...food]);
  assert.equal(r.features[0].properties["_inside.inside"], "5 shops (3 clothes shops, pharmacy, shoes shop) · 2 fast-food places · ATM");
  assert.deepEqual(s.breakdowns.find((b) => b.key === "inside.has").counts.map((c) => c.label).sort(), ["ATM", "Clothes shop", "Fast-food place", "Pharmacy", "Shoes shop"].sort());
});

test("a shop's kind as said: no \"variety store shop\"", async () => {
  const { shopName } = await import("../js/map/plugins/inside/index.js");
  assert.deepEqual([shopName({ shop: "variety_store" }), shopName({ shop: "clothes" }), shopName({ shop: "supermarket" })], ["variety store", "clothes shop", "supermarket"]);
});
