import { test } from "node:test";
import assert from "node:assert/strict";
import { isArrival, distanceTo, markArrivals, isBase } from "../js/lifts.js";
import { layerSummary, sortItems } from "../js/layerbar.js";
import { summarize } from "../js/featureinfo.js";
import { makeFilter } from "../js/filters.js";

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
  assert.ok(makeFilter(["arrivals"])({ highway: "bus_stop" }, "node"));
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
  markArrivals([village, upper], [lot({ amenity: "parking" }, [6.8395, 46.2595], 0.0003), node({ highway: "bus_stop" }, [6.8402, 46.2601])]);
  assert.equal(isBase(village.properties), true);
  assert.equal(isBase(upper.properties), false);
});

test("the bottom is the lower end, from heights: a lift drawn downhill", () => {
  const drawnDown = lift(3, "Linga", [[6.850, 46.270], [6.840, 46.260]]);
  markArrivals([drawnDown], [node({ amenity: "parking" }, [6.840, 46.2601])]);
  assert.equal(isBase(drawnDown.properties), false); // its first point taken as the bottom
  assert.equal(isBase(drawnDown.properties, 1700, 1126), true); // its last point is lower: the bottom
  assert.equal(isBase(drawnDown.properties, NaN, 1126), false); // a height missing: its first point
});

test("the panel counts base and mid-mountain lifts, and lists base lifts first", () => {
  const items = [{ name: "Coquelets", base: false }, { name: "Linga", base: true }, { name: "Super-Châtel", base: true }];
  const low = { Linga: 1126, "Super-Châtel": 1208, Coquelets: 1600 };
  assert.deepEqual(sortItems(items, "base", { lowOf: (i) => low[i.name] }).map((i) => i.name), ["Linga", "Super-Châtel", "Coquelets"]);
  const s = layerSummary({ type: "FeatureCollection", features: [
    { ...lift(1, "Linga", [[0, 0], [0, 0.01]]), properties: { ...lift(1, "Linga", []).properties, _base: true } },
    { ...lift(2, "Coquelets", [[1, 0], [1, 0.01]]), properties: { ...lift(2, "Coquelets", []).properties, _base: false } },
  ] });
  assert.deepEqual(s.bases, { base: 1, mid: 1 });
  assert.equal(layerSummary({ type: "FeatureCollection", features: [lift(1, "Linga", [[0, 0], [0, 1]])] }).bases, null);
});

test("a lift's popup says where it starts", () => {
  const rows = (p) => Object.fromEntries(summarize({ name: "Linga", aerialway: "chair_lift", ...p }).rows.map((r) => [r[0], r[1]]));
  assert.match(rows({ _base: true }).starts, /^at the base/);
  assert.match(rows({ _base: false }).starts, /^mid-mountain/);
  assert.equal(rows({}).starts, undefined);
});
