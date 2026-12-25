import { test } from "node:test";
import assert from "node:assert/strict";
import { isArrival, distanceTo, arrivalsAtEnds, isBase, ARRIVAL_RULES } from "../js/map/plugins/lifts/ends.js";
import { enrichLayer, fieldsFor } from "../js/map/plugins/index.js";
import { layerSummary, sortItems } from "../js/map/core/layerbar.js";
import { summarize } from "../js/map/core/featureinfo.js";
import { makeFilter } from "../js/shared/filters.js";

// Near Châtel: 0.001° of latitude is about 110 m.
const lift = (id, name, coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, name, aerialway: "chair_lift" }, geometry: { type: "LineString", coordinates: coords } });
const node = (tags, c) => ({ type: "Feature", properties: tags, geometry: { type: "Point", coordinates: c } });
const lot = (tags, [x, y], r) => ({ type: "Feature", properties: tags, geometry: { type: "Polygon", coordinates: [[[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r]]] } });

test("ways of arriving: public car parks, bus stops, stations; not private car parks", () => {
  assert.ok(isArrival({ amenity: "parking" }));
  assert.ok(isArrival({ amenity: "parking", access: "customers" }));
  assert.ok(!isArrival({ amenity: "parking", access: "private" }));
  assert.ok(isArrival({ highway: "bus_stop" }));
  assert.ok(isArrival({ public_transport: "platform", bus: "yes" }));
  assert.ok(isArrival({ railway: "halt" }));
  assert.ok(!isArrival({ amenity: "restaurant" }));
  // The same rules, as data, built in the worker (js/shared/filters.js "rules").
  const inWorker = makeFilter(["rules", structuredClone(ARRIVAL_RULES)]);
  assert.ok(inWorker({ highway: "bus_stop" }, "node"));
  assert.ok(inWorker({ amenity: "parking", access: "customers" }, "way"));
  assert.ok(!inWorker({ amenity: "parking", access: "no" }, "way"));
});

test("distance to a car park: to its outline, 0 inside it", () => {
  const p = lot({ amenity: "parking" }, [6.84, 46.26], 0.001);
  assert.equal(distanceTo([6.84, 46.26], p), 0);
  const d = distanceTo([6.84, 46.263], p); // 0.002° north of its edge
  assert.ok(d > 200 && d < 240, d);
});

test("a base lift has a way of arriving by its bottom station; a mid-mountain one doesn't", () => {
  const village = lift(1, "Super-Châtel", [[6.840, 46.260], [6.850, 46.270]]);
  const upper = lift(2, "Coquelets", [[6.850, 46.270], [6.855, 46.275]]);
  const arrivals = [lot({ amenity: "parking" }, [6.8395, 46.2595], 0.0003), node({ highway: "bus_stop" }, [6.8402, 46.2601])];
  assert.equal(isBase(arrivalsAtEnds(village, arrivals)), true);
  assert.equal(isBase(arrivalsAtEnds(upper, arrivals)), false);
});

test("the bottom is the lower end, from heights: a lift drawn downhill", () => {
  const drawnDown = lift(3, "Linga", [[6.850, 46.270], [6.840, 46.260]]);
  const at = arrivalsAtEnds(drawnDown, [node({ amenity: "parking" }, [6.840, 46.2601])]);
  assert.equal(isBase(at), false); // its first point taken as the bottom
  assert.equal(isBase(at, 1700, 1126), true); // its last point is lower: the bottom
  assert.equal(isBase(at, NaN, 1126), false); // a height missing: its first point
});

test("the lifts plugin: its own query for ways of arriving, then heights once drawn", async () => {
  const drawnDown = lift(3, "Linga", [[6.850, 46.270], [6.840, 46.260]]);
  const asked = [];
  const osm = async (bbox, rules) => { asked.push({ bbox, rules }); return [node({ amenity: "parking" }, [6.840, 46.2601])]; };
  const heights = new Map([["6.85,46.27", 1700], ["6.84,46.26", 1126]]);
  const heightAt = async (p) => heights.get(p.join(","));
  const r = await enrichLayer([drawnDown], { tags: { aerialway: "chair_lift" } }, { bbox: [6.83, 46.25, 6.86, 46.28], osm, heightAt });
  assert.equal(asked.length, 1);
  // Only round its ends, a little past the radius, not the whole box.
  const covers = ([x, y], m) => asked[0].bbox.some((b) => b[0] <= x - m && x + m <= b[2] && b[1] <= y - m && y + m <= b[3]);
  assert.ok(covers([6.85, 46.27], 0.0009) && covers([6.84, 46.26], 0.0009));
  assert.ok(asked[0].bbox.every((b) => b[2] - b[0] < 0.02 && b[3] - b[1] < 0.02));
  assert.equal(drawnDown.properties["_lifts.base"], false); // from how OSM draws it
  assert.deepEqual(await r.later[0], [["way/3", { "_lifts.base": true }]]); // then from heights
  assert.equal(r.stats.arrivals, 1);
  // Without heights (tests, or none to be had): no later facts.
  assert.deepEqual((await enrichLayer([lift(4, "X", [[6.85, 46.27], [6.84, 46.26]])], { tags: { aerialway: "chair_lift" } }, { bbox: [6.83, 46.25, 6.86, 46.28], osm })).later, []);
});

test("the panel counts base and mid-mountain lifts, and lists base lifts first", () => {
  const fields = fieldsFor({ tags: { aerialway: "chair_lift" } });
  const v = (base) => ({ "lifts.base": base });
  const items = [{ name: "Coquelets", values: v(false) }, { name: "Linga", values: v(true) }, { name: "Super-Châtel", values: v(true) }];
  const low = { Linga: 1126, "Super-Châtel": 1208, Coquelets: 1600 };
  assert.deepEqual(sortItems(items, "field:lifts.base", { lowOf: (i) => low[i.name], fields }).map((i) => i.name), ["Linga", "Super-Châtel", "Coquelets"]);
  const s = layerSummary({ type: "FeatureCollection", features: [
    { ...lift(1, "Linga", [[0, 0], [0, 0.01]]), properties: { ...lift(1, "Linga", []).properties, "_lifts.base": true } },
    { ...lift(2, "Coquelets", [[1, 0], [1, 0.01]]), properties: { ...lift(2, "Coquelets", []).properties, "_lifts.base": false } },
  ] }, {}, { fields });
  assert.deepEqual(s.breakdowns.map((b) => b.counts.map((c) => `${c.n} ${c.label}`).join(" · ")), ["1 base · 1 mid-mountain"]);
  assert.deepEqual(s.items.find((i) => i.name === "Linga").badges.map((b) => b.label), ["base"]);
  assert.deepEqual(s.items.find((i) => i.name === "Coquelets").badges, []);
  assert.deepEqual(layerSummary({ type: "FeatureCollection", features: [lift(1, "Linga", [[0, 0], [0, 1]])] }, {}, { fields }).breakdowns, []);
});

test("a lift's popup says where it starts", () => {
  const fields = fieldsFor({ tags: { aerialway: "chair_lift" } });
  const rows = (p) => Object.fromEntries(summarize({ name: "Linga", aerialway: "chair_lift", ...p }, { fields }).rows.map((r) => [r[0], r[1]]));
  assert.match(rows({ "_lifts.base": true }).starts, /^at the base/);
  assert.match(rows({ "_lifts.base": false }).starts, /^mid-mountain/);
  assert.equal(rows({}).starts, undefined);
});

test("arrivals found by grid: the same as each to each, near cell edges and far north", () => {
  // A bus stop 190 m east of a lift's bottom at 68.4° (Riksgränsen): east-west a
  // cell is narrower than the radius there. And one 210 m away: not by it.
  const north = lift(4, "Nordalsliften", [[18.1250, 68.4250], [18.1400, 68.4300]]);
  const kx = 111320 * Math.cos((68.425 * Math.PI) / 180);
  const by = node({ highway: "bus_stop" }, [18.1250 + 190 / kx, 68.4250]);
  const far = node({ highway: "bus_stop" }, [18.1250 + 210 / kx, 68.4250]);
  assert.deepEqual(arrivalsAtEnds(north, [by]), [true, false]);
  assert.deepEqual(arrivalsAtEnds(north, [far]), [false, false]);
  // A car park across a cell edge from the lift (cells are 0.005°).
  const edge = lift(5, "Edge", [[6.8449, 46.2649], [6.86, 46.28]]);
  assert.deepEqual(arrivalsAtEnds(edge, [lot({ amenity: "parking" }, [6.8452, 46.2652], 0.0002)]), [true, false]);
});
