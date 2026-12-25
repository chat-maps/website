// What an unnamed thing is inside, as a stand-in for its name
// (js/map/plugins/within): a playground named after its park or school. Issue #158.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields, applyLater, standIns } from "../js/map/plugins/index.js";
import { layerSummary, sortItems } from "../js/map/core/layerbar.js";
import { nearStreets } from "../js/map/core/streets.js";
import { labelPoints } from "../js/map/core/labels.js";
import { buildSVG } from "../js/map/core/svg.js";
import { matchRules } from "../js/shared/rules.js";
import { summarize } from "../js/map/core/featureinfo.js";

let id = 0;
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (geometry, tags) => ({ type: "Feature", geometry, properties: { "@type": "way", "@id": ++id, ...tags } });
const point = (x, y, tags) => feature({ type: "Point", coordinates: [x, y] }, tags);
// (One box or several, as data.js's osm takes them.)
const osmOf = (all) => async (box, rules) => {
  if (Array.isArray(box[0])) return [...new Set((await Promise.all(box.map((b) => osmOf(all)(b, rules)))).flat())];
  const [w, s, e, n] = box;
  const t = matchRules(rules);
  // (Any area the box overlaps, as the GOB gives them.)
  const overlaps = (ring) => Math.min(...ring.map((p) => p[0])) <= e && Math.max(...ring.map((p) => p[0])) >= w && Math.min(...ring.map((p) => p[1])) <= n && Math.max(...ring.map((p) => p[1])) >= s;
  return all.filter((f) => t(f.properties) && overlaps(f.geometry.coordinates[0]));
};
const PLAYGROUNDS = { tags: { leisure: "playground" } };
// The later facts put on, those that come, as js/main.js does.
const settle = async (r, layer) => {
  for (const l of await Promise.allSettled(r.later)) if (l.value) applyLater({ features: r.features }, l.value);
  standIns(r.features, layer);
  return r;
};
const noStreets = async () => new Map();
const enrich = async (features, others) => {
  const r = await settle(await enrichLayer(features, PLAYGROUNDS, { bbox: [0, 0, 1, 1], osm: osmOf(others), streets: noStreets }), PLAYGROUNDS);
  return { ...r, fc: { type: "FeatureCollection", features: r.features } };
};

test("an unnamed playground is called after what it's in: a park before a school before a subdivision", async () => {
  const subdivision = feature(square(0, 0, 0.1), { landuse: "residential", name: "Huron Village" });
  const school = feature(square(0.01, 0.01, 0.02), { amenity: "school", name: "Southridge Public School" });
  const park = feature(square(0.05, 0.05, 0.02), { leisure: "park", name: "Argyle Park" });
  const bigPark = feature(square(0.04, 0.04, 0.05), { leisure: "park", name: "Huron Natural Area" });
  const inPark = point(0.06, 0.06, { leisure: "playground" });
  const atSchool = point(0.02, 0.02, { leisure: "playground" });
  const inSubdivision = point(0.095, 0.005, { leisure: "playground" });
  const nowhere = point(0.5, 0.5, { leisure: "playground" });
  const named = point(0.061, 0.061, { leisure: "playground", name: "Splash Pad" });
  const { features } = await enrich([inPark, atSchool, inSubdivision, nowhere, named], [subdivision, school, park, bigPark]);
  // (The smaller of two parks it's in.)
  assert.equal(features[0].properties._standin, "Argyle Park");
  assert.equal(features[0].properties._standinRef, `way/${park.properties["@id"]}`);
  assert.equal(features[1].properties._standin, "Southridge Public School");
  assert.equal(features[2].properties._standin, "Huron Village");
  assert.equal(features[3].properties._standin, undefined);
  assert.equal(features[4].properties._standin, undefined); // its own name
});

test("church land, resorts, water parks, campgrounds and shopping centres name them too", async () => {
  const areas = [
    feature(square(0, 0, 0.01), { landuse: "religious", name: "Carmel New Church" }),
    feature(square(0.1, 0, 0.01), { leisure: "resort", name: "Bingemans" }),
    feature(square(0.2, 0, 0.01), { tourism: "caravan_site", name: "Pioneer Sportsmen Club" }),
    feature(square(0.3, 0, 0.01), { landuse: "retail", name: "The Boardwalk" }),
    feature(square(0.4, 0, 0.01), { leisure: "water_park", name: "Bingemans Big Splash" }),
  ];
  const things = areas.map((a) => point(a.geometry.coordinates[0][0][0] + 0.005, 0.005, { leisure: "playground" }));
  const { features } = await enrich(things, areas);
  assert.deepEqual(features.map((f) => f.properties._standin), ["Carmel New Church", "Bingemans", "Pioneer Sportsmen Club", "The Boardwalk", "Bingemans Big Splash"]);
});

test("any layer's points and areas; not lines, nor the kinds of area that name others, nor a plugin's own features", async () => {
  const park = feature(square(0, 0, 0.1), { leisure: "park", name: "Argyle Park" });
  const run = async (layer, f) => (await settle(await enrichLayer([f], layer, { bbox: [0, 0, 1, 1], osm: osmOf([park]), streets: noStreets }), layer)).features[0].properties._standin;
  assert.equal(await run({ tags: { amenity: "toilets" } }, point(0.05, 0.05, { amenity: "toilets" })), "Argyle Park");
  assert.equal(await run({ tags: { leisure: "pitch" } }, feature(square(0.04, 0.04, 0.001), { leisure: "pitch" })), "Argyle Park");
  assert.equal(await run({ tags: { highway: "footway" } }, feature({ type: "LineString", coordinates: [[0.05, 0.05], [0.06, 0.06]] }, { highway: "footway" })), undefined);
  assert.equal(await run({ tags: { leisure: "park" } }, feature(square(0.04, 0.04, 0.01), { leisure: "park" })), undefined);
  assert.equal(await run({ tags: { amenity: "toilets" }, source: { plugin: "sheet" } }, point(0.05, 0.05, { amenity: "toilets" })), undefined);
});

test("what it says about itself comes first: brand, house name, address, ref", async () => {
  const park = feature(square(0, 0, 0.1), { leisure: "park", name: "Argyle Park" });
  const things = [
    point(0.05, 0.05, { amenity: "cafe", brand: "Tim Hortons", "addr:housenumber": "1", "addr:street": "King Street" }),
    point(0.05, 0.05, { building: "house", "addr:housenumber": "35", "addr:street": "Dekay Street" }),
    point(0.05, 0.05, { amenity: "parking", ref: "P3" }),
  ];
  const layer = { tags: { amenity: "cafe" } };
  const r = await settle(await enrichLayer(things, layer, { bbox: [0, 0, 1, 1], osm: osmOf([park]), streets: noStreets }), layer);
  assert.deepEqual(r.features.map((f) => [f.properties._standin, f.properties["_within.in"]]), [["Tim Hortons", undefined], ["35 Dekay Street", undefined], ["P3", undefined]]);
});

test("a stand-in name labels it, marked as one; in the panel it's listed, marked too", async () => {
  const park = feature(square(0, 0, 0.1), { leisure: "park", name: "Argyle Park" });
  const { fc, fields } = await enrich([point(0.05, 0.05, { leisure: "playground" }), point(0.5, 0.5, { leisure: "playground" })], [park]);
  const [label] = labelPoints(fc);
  assert.deepEqual([label.name, label.standIn, label.standInRef], ["Argyle Park", true, `way/${park.properties["@id"]}`]);
  assert.equal(labelPoints(fc).length, 1);
  const s = layerSummary(fc, {}, { fields: fitFields(fields, fc.features) });
  assert.deepEqual(s.items.map((i) => [i.name, i.standIn]), [["Argyle Park", true]]);
  assert.equal(s.unnamed, 1);
});

test("the popup says what it's in, and that a school's may be closed in school hours", async () => {
  const school = feature(square(0, 0, 0.1), { amenity: "school", name: "Southridge Public School" });
  const { features, fields } = await enrich([point(0.05, 0.05, { leisure: "playground" })], [school]);
  const rows = summarize(features[0].properties, { fields: fitFields(fields, features) }).rows;
  assert.match(rows.find((r) => r[0] === "in")[1], /^Southridge Public School \(school grounds: may be closed/);
});

test("in the SVG: in italics, and not where what it's named after is labelled too", async () => {
  const park = feature(square(0, 0, 0.01), { leisure: "park", name: "Argyle Park" });
  const { fc } = await enrich([point(0.005, 0.005, { leisure: "playground" })], [park]);
  const layer = (lid, geojson) => ({ id: lid, label: lid, geojson, style: { visible: true, labels: true, color: "#16a34a", width: 2 } });
  const args = { title: "t", bounds: [-0.01, -0.01, 0.02, 0.02], width: 400, height: 400, legend: false };
  const alone = buildSVG({ ...args, layers: [layer("playgrounds", fc)] });
  assert.match(alone, /<text[^>]*font-style="italic"[^>]*>Argyle Park<\/text>/);
  const both = buildSVG({ ...args, layers: [layer("playgrounds", fc), layer("parks", { type: "FeatureCollection", features: [park] })] });
  assert.equal((both.match(/>Argyle Park<\/text>/g) || []).length, 1);
  assert.doesNotMatch(both, /font-style="italic"/);
});

// Streets near points (js/map/core/streets.js streetsNearAll), from a fixed set of streets.
const KING = { type: "Feature", properties: { name: "King Street" }, geometry: { type: "LineString", coordinates: [[0.5, 0.5], [0.5, 0.6]] } };
const streetsOf = (all) => async (points) => new Map(points.map((p, i) => [i, nearStreets(p, all)]).filter(([, s]) => s));

test("the rest are called by the streets they're near, unnamed parks too; listed last, not labelled (#63)", async () => {
  const park = feature(square(0, 0, 0.1), { leisure: "park", name: "Argyle Park" });
  const things = [
    point(0.05, 0.05, { amenity: "parking" }), // in Argyle Park
    point(0.5005, 0.55, { amenity: "parking" }), // by King Street
    point(0.9, 0.9, { amenity: "parking" }), // nowhere
    point(0.5, 0.501, { amenity: "parking", name: "Zed Lot" }),
  ];
  const layer = { tags: { amenity: "parking" } };
  const r = await enrichLayer(things, layer, { bbox: [0, 0, 1, 1], osm: osmOf([park]), streets: streetsOf([KING]) });
  const fc = { type: "FeatureCollection", features: r.features };
  await settle(r, layer);
  assert.deepEqual(fc.features.map((f) => f.properties._standin), ["Argyle Park", "near King Street", undefined, undefined]);
  assert.equal(fc.features[1].properties._standinNear, true);
  assert.deepEqual(labelPoints(fc).map((l) => l.name), ["Argyle Park", "Zed Lot"]);
  const s = layerSummary(fc, {}, { fields: fitFields(r.fields, fc.features) });
  assert.deepEqual(sortItems(s.items, "name").map((i) => i.name), ["Argyle Park", "Zed Lot", "near King Street"]);
  // Closest to a pin: by distance alone.
  const d = { "near King Street": 1, "Argyle Park": 2, "Zed Lot": 3 };
  assert.deepEqual(sortItems(s.items, "pin", { nearOf: (i) => d[i.name] }).map((i) => i.name), ["near King Street", "Argyle Park", "Zed Lot"]);
  // An unnamed park: not named after what it's in, but by its streets.
  const parks = { tags: { leisure: "park" } };
  const unnamed = feature(square(0.5001, 0.55, 0.0005), { leisure: "park" });
  const p = await enrichLayer([unnamed], parks, { bbox: [0, 0, 1, 1], osm: osmOf([feature(square(0.4, 0.4, 0.3), { landuse: "residential", name: "Huron Village" })]), streets: streetsOf([KING]) });
  await settle(p, parks);
  assert.equal(p.features[0].properties._standin, "near King Street");
});

test("streets for many points: none read when that's too many tiles", async () => {
  const { streetsNearAll } = await import("../js/map/core/streets.js");
  let fetched = 0;
  const fetch = async () => (fetched++, new Response("", { status: 404 }));
  const far = Array.from({ length: 20 }, (_, i) => [i, i]);
  assert.equal((await streetsNearAll(far, { fetch, maxTiles: 10, tiles: "t/{z}/{x}/{y}" })).size, 0);
  assert.equal(fetched, 0);
});

test("a cross street isn't the same street by another name (\"7 Upper Mercer Street\")", () => {
  const st = (name, coordinates) => ({ type: "Feature", properties: { name }, geometry: { type: "LineString", coordinates } });
  const streets = [st("Upper Mercer Street", [[0, 0], [0.002, 0]]), st("7 Upper Mercer Street", [[0.001, 0], [0.001, 0.0005]]), st("Veronica Drive", [[0.002, -0.001], [0.002, 0.001]])];
  assert.equal(nearStreets([0.001, 0.0001], streets), "near Upper Mercer Street & Veronica Drive");
});

// Malls (issue #156): shops in them, with no address of their own.
test("a shop with no address in a mall is in the mall, with the mall's address (#156)", async () => {
  const mall = feature(square(0, 0, 0.01), { shop: "mall", name: "Fairview Park", "addr:housenumber": "2960", "addr:street": "Kingsway Drive" });
  const things = [
    point(0.005, 0.005, { shop: "chemist", name: "Shoppers Drug Mart" }),
    point(0.006, 0.006, { shop: "shoes", name: "Payless", "addr:housenumber": "1", "addr:street": "Elsewhere Road" }), // its own address
    point(0.5, 0.5, { shop: "shoes", name: "Far Shoes" }),
    point(0.007, 0.007, { shop: "clothes" }), // named after the mall: not said twice
  ];
  const layer = { tags: { shop: ["chemist", "shoes", "clothes"] } };
  const r = await enrichLayer(things, layer, { bbox: [0, 0, 1, 1], osm: osmOf([mall]), streets: async () => new Map() });
  // (Once it's drawn: nothing drawn needs it.)
  assert.ok(r.features.every((f) => f.properties["_within.mall"] === undefined));
  await settle(r, layer);
  const fields = fitFields(r.fields, r.features);
  const s = layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields });
  const facts = Object.fromEntries(s.items.map((i) => [i.name, i.facts[0] || ""]));
  assert.equal(facts["Shoppers Drug Mart"], "in Fairview Park mall");
  assert.equal(facts["Payless"], "1 Elsewhere Road");
  assert.equal(facts["Far Shoes"], "");
  assert.equal(facts["Fairview Park"], ""); // named after the mall
  const rows = summarize(r.features[0].properties, { fields }).rows;
  assert.deepEqual(rows.filter((x) => ["in", "mall's address"].includes(x[0])).map((x) => x.slice(0, 2)), [["in", "Fairview Park mall"], ["mall's address", "2960 Kingsway Drive"]]);
  assert.deepEqual(s.items.find((i) => i.name === "Shoppers Drug Mart").facts, ["in Fairview Park mall"]);
  // Named after the mall: "in" once.
  assert.equal(summarize(r.features[3].properties, { fields }).rows.filter((x) => x[0] === "in").length, 1);
});

test("a layer doesn't wait for its malls; one of the malls and streets failing leaves the other's facts", async () => {
  const layer = { tags: { shop: "chemist" } };
  const mall = feature(square(0, 0, 0.01), { shop: "mall", name: "Fairview Park" });
  const shop = () => point(0.005, 0.005, { shop: "chemist", name: "Drug Mart" });
  let answer;
  const slow = (b, rules) => (rules[0].shop === "mall" ? new Promise((r) => (answer = () => r([mall]))) : Promise.resolve([]));
  const r = await enrichLayer([shop()], layer, { bbox: [0, 0, 1, 1], osm: slow, streets: noStreets }); // (hangs, if it waited)
  answer();
  await settle(r, layer);
  assert.equal(r.features[0].properties["_within.mall"], "Fairview Park");
  // The streets fail, then the malls.
  const things = () => [shop(), point(0.5005, 0.55, { shop: "chemist" })];
  const a = await enrichLayer(things(), layer, { bbox: [0, 0, 1, 1], osm: osmOf([mall]), streets: async () => { throw new Error("no tiles"); } });
  await settle(a, layer);
  assert.equal(a.features[0].properties["_within.mall"], "Fairview Park");
  const noMalls = async (b, rules) => { if (rules.length === 1 && rules[0].shop === "mall") throw new Error("no malls"); return []; };
  const b = await enrichLayer(things(), layer, { bbox: [0, 0, 1, 1], osm: noMalls, streets: streetsOf([KING]) });
  await settle(b, layer);
  assert.equal(b.features[1].properties["_within.near"], "King Street");
});

test("a layer doesn't wait for what its things are in; one failing leaves the rest", async () => {
  const park = feature(square(0, 0, 0.1), { leisure: "park", name: "Argyle Park" });
  const things = () => [point(0.05, 0.05, { leisure: "playground" }), point(0.5005, 0.55, { leisure: "playground" })];
  let answer;
  const slow = (b, rules) => (rules.length > 1 ? new Promise((r) => (answer = () => r([park]))) : Promise.resolve([]));
  const r = await enrichLayer(things(), PLAYGROUNDS, { bbox: [0, 0, 1, 1], osm: slow, streets: streetsOf([KING]) }); // (hangs, if it waited)
  assert.deepEqual(r.features.map((f) => f.properties._standin), [undefined, undefined]);
  answer();
  await settle(r, PLAYGROUNDS);
  assert.deepEqual(r.features.map((f) => f.properties._standin), ["Argyle Park", "near King Street"]);
  // The parks fail: the streets still come.
  const osm = async (b, rules) => { if (rules.length > 1) throw new Error("no parks"); return []; };
  const s = await settle(await enrichLayer(things(), PLAYGROUNDS, { bbox: [0, 0, 1, 1], osm, streets: streetsOf([KING]) }), PLAYGROUNDS);
  assert.equal(s.features[1].properties._standin, "near King Street");
});

test("a mall's name says it's a mall: \"Fairview Park mall\", but \"Stanley Park Mall\" as it is", async () => {
  const { mallPhrase } = await import("../js/map/plugins/within/index.js");
  assert.deepEqual(["Fairview Park", "Stanley Park Mall", "Market Square", "Conestoga", "St. Jacobs Outlets"].map(mallPhrase), ["Fairview Park mall", "Stanley Park Mall", "Market Square", "Conestoga mall", "St. Jacobs Outlets"]);
});

test("named things are looked for in malls only, round each one, not in a box round them all (#277)", async () => {
  const asked = [];
  const osm = async (boxes, rules) => { asked.push({ boxes, rules }); return []; };
  const areas = [feature(square(0, 0, 0.01), { name: "Alta", landuse: "winter_sports" }), feature(square(3, 3, 0.01), { name: "Brian Head", landuse: "winter_sports" })];
  await enrichLayer(areas, { tags: { landuse: "winter_sports" } }, { bbox: [0, 0, 4, 4], osm });
  // (The ski area plugin asks for its own things too.)
  const mine = asked.filter((a) => a.rules.some((r) => r.shop === "mall" || r.leisure === "park"));
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].rules, [{ shop: "mall", name: "*" }]);
  assert.equal(mine[0].boxes.length, 2);
  assert.ok(mine[0].boxes.every((b) => b[2] - b[0] < 0.05));
});

test("what unnamed things are in is asked of named areas alone, the sidecar's named-areas copy; malls not (#383)", async () => {
  const asked = [];
  const osm = async (boxes, rules, opts) => { asked.push({ rules, opts }); return []; };
  const things = [feature(square(0, 0, 0.001), { leisure: "playground" }), feature(square(0.5, 0.5, 0.001), { shop: "bakery", name: "Bread" })];
  await enrichLayer(things, { tags: { leisure: "playground" } }, { bbox: [0, 0, 1, 1], osm });
  const containers = asked.find((a) => a.rules.some((r) => r.leisure === "park"));
  assert.equal(containers.opts.areas, true);
  // (And only whether each is in them is wanted: their points, for simplified outlines.)
  assert.equal(containers.opts.coarse.length, 1);
  assert.ok(Math.abs(containers.opts.coarse[0][0] - 0.0005) < 1e-9);
  const malls = asked.find((a) => a.rules.length === 1 && a.rules[0].shop === "mall");
  assert.ok(!malls.opts?.areas);
});
