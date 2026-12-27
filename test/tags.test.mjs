// Any OSM tag as a field to colour by and filter on (issue #374): js/map/plugins/tags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { fieldsFor, fitFields, filterChoices, colorables, fieldByKey, classesOf } from "../js/map/plugins/index.js";
import { filterTest } from "../js/map/core/where.js";
import { keysOf } from "../js/map/plugins/tags/index.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

// Schools round Waterloo, as OSM tags them.
const BOARDS = ["Waterloo Region District School Board", "Waterloo Catholic District School Board", "Conseil scolaire catholique MonAvenir"];
const schools = Array.from({ length: 40 }, (_, i) => ({
  type: "Feature", geometry: { type: "Point", coordinates: [-80.5 + i * 0.001, 43.45] },
  properties: {
    "@type": "node", "@id": 100 + i, amenity: "school", name: `School ${i}`, "addr:housenumber": String(i), ref: `S${i}`,
    ...(i % 10 === 9 ? {} : { operator: BOARDS[i % 3] }), ...(i % 2 ? { "isced:level": "1" } : { "isced:level": "1;2" }),
    ...(i === 0 ? { note: "odd one" } : {}),
  },
}));

test("tags: the keys that sort a layer's features, not the ones that name them", () => {
  const keys = keysOf(schools, { tags: { amenity: "school" } });
  // (Commonest first: every school has isced:level, 36 of 40 an operator.)
  assert.deepEqual(keys, ["isced:level", "operator"]);
  // Names, addresses, refs (one per school), the layer's own tag, a note on one: none.
  for (const k of ["name", "addr:housenumber", "ref", "amenity", "note", "@id"]) assert.ok(!keys.includes(k), k);
});

test("tags: a layer's operator, fitted to its schools, to colour by and filter on", () => {
  const layer = { id: "l1", label: "schools", tags: { amenity: "school" }, style: {} };
  const fields = fitFields(fieldsFor(layer, null, schools), schools);
  const op = fieldByKey("tags.operator", fields);
  assert.ok(op, fields.map((f) => f.key).join());
  assert.equal(op.prop, "operator");
  // (As many of each: by name.)
  const sorted = [...BOARDS].sort();
  assert.deepEqual(op.classes.map((c) => c.value), [...sorted, "none"]);
  assert.ok(colorables(layer, fields).some((f) => f.key === "tags.operator"));
  // Each board its own colour; none grey.
  assert.equal(new Set(op.classes.slice(0, 3).map((c) => c.color)).size, 3);
  assert.equal(op.classes[3].color, "#c8c8c8");
  assert.deepEqual(classesOf(op, schools[1].properties).map((c) => c.value), [BOARDS[1]]);
  assert.deepEqual(filterChoices(op, schools).map((c) => [c.value, c.count]), [[sorted[0], 12], [sorted[1], 12], [sorted[2], 12], ["none", 4]]);
  const keep = filterTest([{ field: "tags.operator", op: "in", value: [BOARDS[1]] }], fields);
  assert.equal(schools.filter((f) => keep(f.properties)).length, 12);
  // A ;-list counts in each (isced:level=1;2).
  assert.deepEqual(filterChoices(fieldByKey("tags.isced:level", fields), schools).map((c) => [c.value, c.count]), [["1", 40], ["2", 20]]);
});

test("tags: before its features, the panel offers only the tags a layer uses", () => {
  const layer = { id: "l1", label: "schools", tags: { amenity: "school" }, style: { colorBy: "tags.operator" } };
  assert.deepEqual(colorables(layer).filter((f) => f.tag).map((f) => f.key), ["tags.operator"]);
  assert.deepEqual(colorables({ ...layer, style: {} }).filter((f) => f.tag), []);
  // And a saved map's colour is a field still, by its key alone.
  assert.equal(fieldByKey("tags.operator")?.prop, "operator");
});

test("tags: a plugin's own field of the name wins (restaurants' cuisine, poi's)", () => {
  const layer = { id: "l1", label: "restaurants", tags: { amenity: "restaurant" }, style: {} };
  const food = schools.map((f, i) => ({ ...f, properties: { ...f.properties, amenity: "restaurant", cuisine: ["pizza", "thai"][i % 2] } }));
  const keys = fieldsFor(layer, null, food).map((f) => f.key);
  assert.ok(keys.includes("poi.cuisine"), keys.join());
  assert.ok(!keys.includes("tags.cuisine"), keys.join());
});

test("tags: 'schools coloured by operator', then 'only Waterloo Catholic'", async () => {
  // The layer's fields as the app has them: fitted to its features once read.
  const fields = (l) => fitFields(fieldsFor(l, null, schools), schools);
  const say = (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields });
  const spec = emptySpec();
  await say(spec, "schools coloured by operator");
  assert.deepEqual(spec.layers.map((l) => [l.label, l.style.colorBy]), [["schools", "tags.operator"]]);
  await say(spec, "only waterloo catholic");
  assert.deepEqual(spec.layers[0].where, [{ field: "tags.operator", op: "in", value: [BOARDS[1]] }]);
});

test("tags: 'only waterloo catholic' is the board, not the denomination; colouring a layer added before its data's read", async () => {
  const cath = schools.map((f, i) => ({ ...f, properties: { ...f.properties, ...(f.properties.operator?.includes("atholi") ? { denomination: "catholic" } : {}) } }));
  const fields = (l) => fitFields(fieldsFor(l, null, cath), cath);
  const say = (spec, text, fs = fields) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: fs });
  const spec = emptySpec();
  // (As the app: no fields for a layer until its data's read.)
  await say(spec, "schools coloured by operator", () => []);
  assert.equal(spec.layers[0].style.colorBy, "tags.operator");
  await say(spec, "only waterloo catholic");
  assert.deepEqual(spec.layers[0].where, [{ field: "tags.operator", op: "in", value: [BOARDS[1]] }]);
});

test("tags: yes green, no red, and the other values' colours none of theirs", () => {
  const layer = { id: "l1", label: "bike lanes", tags: { highway: "cycleway" }, style: {} };
  const lanes = ["designated", "designated", "yes", "no", "no", "permissive"].flatMap((v, i) => [0, 1].map((j) => ({ type: "Feature", geometry: { type: "Point", coordinates: [i, j] }, properties: { bicycle: v } })));
  const f = fieldByKey("tags.bicycle", fitFields(fieldsFor(layer, null, lanes), lanes));
  const col = Object.fromEntries(f.classes.map((c) => [c.value, c.color]));
  assert.equal(col.yes, "#16a34a");
  assert.equal(col.no, "#dc2626");
  assert.notEqual(col.designated, col.yes);
  assert.ok(![col.yes, col.no, col.designated].includes(col.permissive), col.permissive);
});

test("copies of a key aren't fields of their own: brand:en, brand:wikipedia, source_ref (language:en is)", async () => {
  const { keysOf } = await import("../js/map/plugins/tags/index.js");
  const fs = [1, 2, 3, 4].map((i) => ({ properties: { brand: `B${i % 2}`, "brand:en": `E${i % 2}`, "brand:wikipedia": `en:B${i % 2}`, source_ref: `s${i % 2}`, "language:en": i % 2 ? "yes" : "no" } }));
  assert.deepEqual(keysOf(fs, { tags: { amenity: "school" } }).sort(), ["brand", "language:en"]);
});

// Restaurants as Toronto's: some tags on a few of them only (#1320).
const many = (n, base, rare) => Array.from({ length: n }, (_, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: [-79.4 + i / 1e4, 43.6] },
  properties: { "@type": "node", "@id": i + 1, name: `R${i}`, ...base, ...Object.fromEntries(Object.entries(rare).filter(([, [every]]) => i % every === 0).map(([k, [every, ...vs]]) => [k, vs[(i / every) % vs.length]])) } }));
const eats = many(2000, { amenity: "restaurant" }, { takeaway: [8, "yes", "no", "only"], delivery: [40, "yes", "no", "only"], "diet:vegan": [50, "yes", "only", "no", "limited"], "diet:halal": [900, "yes"], internet_access: [60, "wlan", "no"], toilets: [90, "yes", "no"], "payment:visa": [40, "yes", "no"] });
const camps = many(600, { tourism: "camp_site" }, { shower: [40, "yes", "no", "hot"], dog: [60, "yes", "leashed", "no"] });
const here = (l) => (l.tags.amenity === "restaurant" ? eats : l.tags.tourism === "camp_site" ? camps : []);
// The layers after these messages: [label, { tag: values }] each.
const after = async (...texts) => {
  const spec = emptySpec();
  for (const text of texts) await interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), lookup: async () => null, fields: (l) => fitFields(fieldsFor(l, null, here(l)), here(l)) });
  return spec.layers.map((l) => [l.label, Object.fromEntries((l.where || []).map((w) => [w.field.replace("tags.", ""), `${w.op} ${[w.value].flat().sort().join()}`]))]);
};

test("tags: useful ones on few things are filters, not colours; the others on few aren't offered (#1320)", () => {
  const layer = { id: "l1", label: "restaurants", tags: { amenity: "restaurant" }, style: {} };
  const fields = fitFields(fieldsFor(layer, null, eats), eats);
  const offered = fields.filter((f) => f.tag && !f.unlisted).map((f) => f.name);
  for (const k of ["takeaway", "delivery", "diet:vegan", "internet_access", "toilets"]) assert.ok(offered.includes(k), k);
  assert.ok(!offered.includes("payment:visa"));
  assert.ok(!offered.includes("diet:halal"), "on 3 of 2,000: by name only");
  const colours = colorables(layer, fields).map((f) => f.key);
  assert.ok(colours.includes("tags.takeaway"));
  assert.ok(!colours.includes("tags.delivery") && !colours.includes("tags.diet:vegan"), colours.join());
  // (Nor once filtered on.)
  const on = { ...layer, where: [{ field: "tags.delivery", op: "in", value: ["yes"] }] };
  assert.ok(!colorables(on, fitFields(fieldsFor(on, null, eats), eats)).some((f) => f.key === "tags.delivery"));
});

test("tags: 'only delivery' is delivery, not takeaway=only (#1320)", async () => {
  assert.deepEqual(await after("restaurants", "only delivery"), [["restaurants", { delivery: "in only,yes" }]]);
  assert.deepEqual(await after("restaurants", "only diet:vegan"), [["restaurants", { "diet:vegan": "in only,yes" }]]);
  assert.deepEqual(await after("restaurants", "only with halal"), [["restaurants", { "diet:halal": "in yes" }]]);
  assert.deepEqual(await after("restaurants", "only takeaway"), [["restaurants", { takeaway: "in only,yes" }]]);
  assert.deepEqual(await after("restaurants", "without wifi"), [["restaurants", { internet_access: "in no,none" }]]);
  assert.deepEqual(await after("restaurants", "with toilets and wifi"), [["restaurants", { toilets: "in yes", internet_access: "in wlan" }]]);
  assert.deepEqual(await after("campgrounds", "only with showers"), [["campgrounds", { shower: "in hot,yes" }]]);
  assert.deepEqual(await after("campgrounds", "dogs allowed"), [["campgrounds", { dog: "in leashed,yes" }]]);
});

test("tags: 'vegan restaurants', 'pubs with a patio and wifi' are one layer, filtered (#1320)", async () => {
  assert.deepEqual(await after("vegan restaurants"), [["restaurants", { "diet:vegan": "in only,yes" }]]);
  assert.deepEqual((await after("pubs with a patio and wifi")).map(([l, w]) => [l, Object.keys(w)]), [["pubs", ["outdoor_seating", "internet_access"]]]);
});

test("tags: a tag's word that asks for a thing still adds it (#1320)", async () => {
  assert.deepEqual(await after("campgrounds", "showers"), [["campgrounds", {}], ["showers", {}]]);
  assert.deepEqual(await after("parks and toilets"), [["parks", {}], ["toilets", {}]]);
  assert.deepEqual(await after("parks with a dog park"), [["parks", {}], ["dog park", {}]]);
  assert.deepEqual(await after("parks with drinking water"), [["parks", {}], ["drinking water", {}]]);
  assert.deepEqual(await after("wheelchair parking"), [["wheelchair parking", {}]]);
});
