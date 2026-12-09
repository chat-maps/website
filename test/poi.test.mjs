// Places of interest by kind in the layer's panel (js/plugins/poi): restaurants
// by cuisine, places of worship by religion, pitches by sport. Issue #6.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields, fieldsFor, classOf } from "../js/plugins/index.js";
import { layerSummary, sortItems } from "../js/core/layerbar.js";
import { kindFor } from "../js/plugins/poi/index.js";

let id = 0;
const place = (tags) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-80.5, 43.45] }, properties: { "@type": "node", "@id": ++id, ...tags } });
async function panel(layer, features) {
  const r = await enrichLayer(features, layer, { bbox: [-81, 43, -80, 44] });
  const fields = fitFields(r.fields, r.features);
  return { fields, s: layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields }) };
}

test("which layers: a kind of place, not one already narrowed to the key", () => {
  assert.equal(kindFor({ tags: { amenity: "restaurant" } }).key, "cuisine");
  assert.equal(kindFor({ tags: { amenity: ["restaurant", "fast_food"] } }).key, "cuisine");
  assert.equal(kindFor({ tags: { amenity: "cafe" }, also: [{ amenity: "fast_food", cuisine: "~coffee_shop" }] }).key, "cuisine");
  assert.equal(kindFor({ tags: { amenity: "place_of_worship" } }).key, "religion");
  assert.equal(kindFor({ tags: { leisure: "pitch" } }).key, "sport");
  assert.equal(kindFor({ tags: { amenity: "restaurant", cuisine: "pizza" } }), null, "pizza places: nothing to break down");
  assert.equal(kindFor({ tags: { leisure: "pitch", sport: "tennis" } }), null);
  assert.equal(kindFor({ tags: { amenity: ["restaurant", "bar"] } }), null, "bars have no cuisine to speak of");
  assert.equal(kindFor({ tags: { shop: "supermarket" } }), null);
  assert.deepEqual(fieldsFor({ tags: { shop: "supermarket" } }).filter((f) => f.plugin === "poi"), []);
});

test("restaurants: the commonest cuisines, the rest as other, a place with several in each", async () => {
  const layer = { tags: { amenity: "restaurant" } };
  const fs = [
    place({ name: "Ennio's", amenity: "restaurant", cuisine: "pizza;italian", "addr:housenumber": "12", "addr:street": "King St" }),
    place({ name: "Trattoria", amenity: "restaurant", cuisine: "italian" }),
    place({ name: "Pho Dau Bo", amenity: "restaurant", cuisine: "vietnamese" }),
    place({ name: "No Tag Diner", amenity: "restaurant" }),
    place({ amenity: "restaurant", cuisine: "italian" }), // unnamed: counted apart, not listed
    ...["a", "b", "c", "d", "e", "f"].map((x) => place({ name: `Odd ${x}`, amenity: "restaurant", cuisine: `rare_${x}` })),
  ];
  const { fields, s } = await panel(layer, fs);
  const f = fields.find((x) => x.key === "poi.cuisine");
  assert.deepEqual(f.classes.slice(0, 2).map((c) => c.label), ["Italian", "Pizza"], "commonest first, in words");
  assert.ok(f.classes.some((c) => c.value === "other"), "past the top eight: other");
  assert.equal(f.classes.at(-1).label, "no cuisine given");
  const b = s.breakdowns.find((x) => x.key === "poi.cuisine");
  const n = Object.fromEntries(b.counts.map((c) => [c.label, c.n]));
  assert.equal(n.Italian, 2, "Ennio's and Trattoria (the unnamed one isn't listed)");
  assert.equal(n.Pizza, 1, "Ennio's counts in both");
  assert.equal(n["no cuisine given"], 1);
  assert.ok(n.other >= 1);
  assert.ok(!b.counts.some((c) => c.n === 0), "no empty classes");
  const ennio = s.items.find((i) => i.name === "Ennio's");
  assert.deepEqual(ennio.values["poi.cuisine"], ["pizza", "italian"], "as tagged");
  assert.equal(ennio.facts[0], "Pizza, Italian", "the kind first, as tagged");
  assert.equal(classOf(f, ennio.rep.properties).value, "italian", "one colour: its commonest value");
  const sorted = sortItems(s.items, "field:poi.cuisine", { fields });
  assert.equal(sorted[0].values["poi.cuisine"][0], "italian", "Trattoria: its first value is the commonest class");
});

test("places of worship by religion; pitches by sport", async () => {
  const w = await panel({ tags: { amenity: "place_of_worship" } }, [
    place({ name: "St. Mary's", amenity: "place_of_worship", religion: "christian", denomination: "catholic" }),
    place({ name: "Beth Jacob", amenity: "place_of_worship", religion: "jewish" }),
  ]);
  assert.deepEqual(w.s.breakdowns[0].counts.map((c) => `${c.n} ${c.label}`), ["1 Christian", "1 Jewish"]);
  const p = await panel({ tags: { leisure: "pitch" } }, [
    place({ name: "Court 1", leisure: "pitch", sport: "basketball;tennis" }),
    place({ name: "Field", leisure: "pitch", sport: "soccer" }),
  ]);
  const n = Object.fromEntries(p.s.breakdowns[0].counts.map((c) => [c.label, c.n]));
  assert.deepEqual(n, { Basketball: 1, Soccer: 1, Tennis: 1 });
});

test("the breakdown counts the places listed, not every one drawn", async () => {
  // Most pitches have no name; the named ones' sports aren't the commonest.
  const p = await panel({ tags: { leisure: "pitch" } }, [
    ...Array.from({ length: 10 }, () => place({ leisure: "pitch", sport: "tennis" })),
    place({ name: "Diamond 1", leisure: "pitch", sport: "baseball" }),
    place({ name: "West Field", leisure: "pitch", sport: "soccer" }),
  ]);
  assert.deepEqual(p.s.breakdowns[0].counts.map((c) => `${c.n} ${c.label}`), ["1 Baseball", "1 Soccer"]);
  assert.equal(p.s.unnamed, 10);
});

test("a breakdown's entry picks out the things it counts", async () => {
  const { inCount } = await import("../js/core/layerbar.js");
  const { s } = await panel({ tags: { amenity: "restaurant" } }, [
    place({ name: "Ennio's", amenity: "restaurant", cuisine: "pizza;italian" }),
    place({ name: "Trattoria", amenity: "restaurant", cuisine: "italian" }),
    place({ name: "Pho", amenity: "restaurant", cuisine: "vietnamese" }),
    place({ name: "Diner", amenity: "restaurant" }),
    ...Array.from({ length: 8 }, (_, i) => place({ name: `Rare ${i}`, amenity: "restaurant", cuisine: `rare_${i}` })),
  ]);
  const b = s.breakdowns[0];
  const pick = (label) => s.items.filter((it) => inCount(it, b.key, b.counts.find((c) => c.label === label).match)).map((it) => it.name).sort();
  assert.deepEqual(pick("Italian"), ["Ennio's", "Trattoria"]);
  assert.deepEqual(pick("Pizza"), ["Ennio's"]);
  assert.deepEqual(pick("no cuisine given"), ["Diner"]);
  const other = b.counts.find((c) => c.label === "other");
  assert.equal(pick("other").length, other.n, "other lists as many as it counts");
  for (const c of b.counts) assert.equal(pick(c.label).length, c.n, `${c.label}: as many as counted`);
});

test("picks add up within a breakdown: Chinese or Indian", async () => {
  const { picksTest, pickedText } = await import("../js/core/layerbar.js");
  const { s } = await panel({ tags: { amenity: "restaurant" } }, [
    place({ name: "Golden Wok", amenity: "restaurant", cuisine: "chinese" }),
    place({ name: "Tandoori Hut", amenity: "restaurant", cuisine: "indian" }),
    place({ name: "Fusion", amenity: "restaurant", cuisine: "indian;chinese" }),
    place({ name: "Trattoria", amenity: "restaurant", cuisine: "italian" }),
  ]);
  const picks = [{ key: "poi.cuisine", label: "Chinese" }, { key: "poi.cuisine", label: "Indian" }];
  assert.deepEqual(s.items.filter(picksTest(s, picks)).map((i) => i.name).sort(), ["Fusion", "Golden Wok", "Tandoori Hut"]);
  assert.deepEqual(s.items.filter(picksTest(s, [])).length, 4, "none picked: all");
  assert.equal(pickedText(picks), "Chinese or Indian");
  assert.equal(pickedText([...picks, { key: "poi.cuisine", label: "Thai" }, { key: "x", label: "Patio" }]), "Chinese, Indian or Thai; Patio");
});

test("picks from two breakdowns: both must hold", async () => {
  const { picksTest } = await import("../js/core/layerbar.js");
  const s = {
    categories: [],
    breakdowns: [
      { key: "a", counts: [{ label: "Italian", match: { value: "italian" } }, { label: "Thai", match: { value: "thai" } }] },
      { key: "b", counts: [{ label: "Patio", match: { value: true } }] },
    ],
  };
  const items = [{ name: "1", values: { a: ["italian"], b: true } }, { name: "2", values: { a: ["italian"] } }, { name: "3", values: { a: ["thai"], b: true } }];
  const t = picksTest(s, [{ key: "a", label: "Italian" }, { key: "a", label: "Thai" }, { key: "b", label: "Patio" }]);
  assert.deepEqual(items.filter(t).map((i) => i.name), ["1", "3"]);
});
