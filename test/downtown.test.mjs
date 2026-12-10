// Tests for js/core/downtown.js (issue #88). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { downtownOf, circlePart, circleOutline, circleRing, resized, CIRCLE_KM, MIN_KM, MAX_KM } from "../js/core/downtown.js";
import { nearestFirst, downtownCount, downtownKm2, downtownOrder, downtownPlan, isDowntownName, kmBetween, offerFor } from "../js/core/parts.js";

const square = (x, y, d = 1) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (osm, name, geometry, extra = {}) => ({ type: "Feature", properties: { osm, name, ...extra }, geometry });
const readerOf = (fs) => { const by = new Map(fs.map((f) => [f.properties.osm, f])); return async (osm) => by.get(osm) || null; };

test("kmBetween: about 111 km a degree of latitude, less of longitude away from the equator", () => {
  assert.ok(Math.abs(kmBetween([0, 0], [0, 1]) - 110.57) < 0.01);
  assert.ok(Math.abs(kmBetween([0, 60], [1, 60]) - 55.66) < 0.1);
});

test("downtownCount: nearest parts until about 5 km², at least one", () => {
  const ps = [1.33, 0.52, 0.25, 0.52, 2.94, 3.05].map((size, i) => ({ osm: `r${i}`, size }));
  assert.equal(downtownCount(ps), 5); // 5.56 km² after five
  assert.equal(downtownCount(ps, 6), 6); // (not yet 6: a sixth)
  assert.equal(downtownCount([{ size: 40 }, { size: 1 }]), 1);
  assert.equal(downtownCount([]), 0);
});

test("nearestFirst: by distance from the middle", () => {
  const ps = [{ osm: "far", centre: [0.1, 0] }, { osm: "near", centre: [0.01, 0] }, { osm: "mid", centre: [0, 0.05] }];
  assert.deepEqual(nearestFirst(ps, [0, 0]).map((p) => p.osm), ["near", "mid", "far"]);
});

// A city of 1 km² parts on a grid, its label point off-centre (at 2,2).
const city = () => {
  const parts = [];
  for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) parts.push({ id: `r${100 + parts.length}`, name: `${x},${y}`, lon: x + 0.5, lat: y + 0.5, km2: 1 });
  const sets = JSON.stringify([{ set: "L10", kind: "community", count: parts.length, coverage: 1, ids: parts.map((p) => p.id), parts }]);
  return feature("r1", "Gridville", square(0, 0, 5), { label_lon: 2.5, label_lat: 2.5, sets });
};

test("downtownOf: the finest set's parts nearest the label point", async () => {
  const dt = await downtownOf("r1", { read: readerOf([city()]) });
  assert.equal(dt.kind, "community");
  assert.equal(dt.parts.length, 25);
  assert.equal(dt.n, 5);
  assert.equal(dt.parts[0].name, "2,2");
  assert.ok(dt.parts.slice(0, 5).every((p) => kmBetween([2.5, 2.5], p.centre) <= 111.4));
});

test("downtownOf: no parts, a circle round the label point", async () => {
  const dt = await downtownOf("r2", { read: readerOf([feature("r2", "Seattle", square(-122.4, 47.5, 0.2), { label_lon: -122.33, label_lat: 47.6, sets: "[]" })]) });
  assert.deepEqual(dt.circle, { lon: -122.33, lat: 47.6, km: CIRCLE_KM });
  assert.equal(dt.parts, undefined);
  assert.equal(await downtownOf("r9", { read: readerOf([]) }), null);
});

test("circlePart: within the city, with how to draw it again", async () => {
  const place = { osm: "r2", name: "Seattle", geometry: square(-122.4, 47.5, 0.1) }; // the circle at its corner sticks out
  const part = circlePart(place, { lon: -122.3, lat: 47.6, km: 1.5 });
  assert.equal(part.osm, "r2:downtown");
  assert.equal(part.name, "Downtown Seattle");
  assert.deepEqual(part.circle, { of: "r2", lon: -122.3, lat: 47.6, km: 1.5 });
  assert.ok(part.bbox[2] <= -122.3 + 1e-9 && part.bbox[3] <= 47.6 + 1e-9); // cut at the city's edge
  const again = await circleOutline(part.circle, { read: readerOf([feature("r2", "Seattle", place.geometry)]) });
  assert.deepEqual(again, part.geometry);
  assert.equal(await circleOutline({ ...part.circle, of: "r9" }, { read: readerOf([]) }), null);
});

test("circleRing: closed, km round the point", () => {
  const ring = circleRing(0, 0, 1, 16);
  assert.deepEqual(ring[0], ring.at(-1));
  assert.ok(ring.every((p) => Math.abs(kmBetween([0, 0], p) - 1) < 0.01));
});

test("resized: a quarter bigger or smaller, within bounds", () => {
  assert.equal(resized(1.5, true), 1.88);
  assert.equal(resized(1.5, false), 1.2);
  assert.equal(resized(MAX_KM, true), MAX_KM);
  assert.equal(resized(MIN_KM, false), MIN_KM);
});

test("offerFor: a big place with a label point offers Downtown first", async () => {
  const o = await offerFor("r1", { read: readerOf([city()]) });
  assert.equal(o.choices[0].label, "Downtown: 5 communities");
  assert.equal(o.choices[0].downtown, true);
  assert.equal(o.choices[0].sample[0], "2,2");
});

test("downtownKm2: by population, 5 km² for 1.3 million, within 2 and 15", () => {
  assert.equal(downtownKm2(1.3e6), 5);
  assert.ok(Math.abs(downtownKm2(2.73e6) - 10.5) < 0.01);
  assert.equal(downtownKm2(50000), 2);
  assert.equal(downtownKm2(14e6), 15);
  assert.equal(downtownKm2(undefined), 5);
});

test("downtownOrder: a part bigger than the downtown waits till last", () => {
  const ps = [{ osm: "islands", centre: [0, -0.01], size: 14 }, { osm: "a", centre: [0, 0.01], size: 1 }, { osm: "b", centre: [0.02, 0], size: 2 }, { osm: "c", centre: [0, 0.03], size: 3 }];
  const o = downtownOrder(ps, [0, 0], 1.3e6);
  assert.deepEqual(o.parts.map((p) => p.osm), ["a", "b", "c", "islands"]);
  assert.equal(o.n, 3);
  assert.equal(o.km2, 5);
});

test("isDowntownName: a city's own downtown, by name", () => {
  for (const n of ["Downtown", "City Centre", "Central Business District", "Centro", "Innenstadt", "Mitte", "Downtown Calgary"]) assert.ok(isDowntownName(n, "Calgary"), n);
  for (const n of ["Downtown Yonge East", "Downtown Commercial Core", "Etobicoke City Centre", "Altstadt", "Downtown Eastside"]) assert.ok(!isDowntownName(n, "Toronto"), n);
});

// Sets as the boundary file has them, with their parts summed up.
const setOf = (set, kind, coverage, parts) => ({ set, kind, count: parts.length, coverage, ids: parts.map((p) => p.id), parts });
const part = (id, name, lon, lat, km2 = 1) => ({ id, name, lon, lat, km2 });

test("downtownPlan: a part the city names Downtown, near its label point, alone to start with", () => {
  const ps = [part("r1", "Old Town", 0, 0), part("r2", "Downtown", 0.01, 0, 1.4), part("r3", "Riverside", 0.02, 0), part("r4", "Uptown", 0.05, 0)];
  const plan = downtownPlan({ name: "Red Deer", label_lon: 0, label_lat: 0, population: 1e5, sets: JSON.stringify([setOf("L10", "district", 0.9, ps)]) });
  assert.equal(plan.n, 1);
  assert.equal(plan.named.osm, "r2");
  assert.deepEqual(plan.parts.map((p) => p.osm), ["r2", "r1", "r3", "r4"]);
});

test("downtownPlan: a named downtown in a set too thin to offer otherwise (Green Bay's districts, 16%)", () => {
  const ps = [part("r2", "Downtown", 0.01, 0), part("r3", "Riverside", 0.02, 0), part("r4", "Uptown", 0.05, 0)];
  const plan = downtownPlan({ name: "Green Bay", label_lon: 0, label_lat: 0, sets: JSON.stringify([setOf("L10", "district", 0.16, ps)]) });
  assert.equal(plan.named.osm, "r2");
  assert.equal(plan.kind, "district");
});

test("downtownPlan: a named one more than 3 km off isn't the city's (Dundas's in Hamilton)", () => {
  const ps = [part("r2", "Central Business District", 0.08, 0), part("r3", "A", 0.01, 0), part("r4", "B", 0.02, 0)];
  assert.equal(downtownPlan({ name: "Hamilton", label_lon: 0, label_lat: 0, sets: JSON.stringify([setOf("L10", "district", 0.35, ps)]) }), null);
  const plan = downtownPlan({ name: "Hamilton", label_lon: 0, label_lat: 0, sets: JSON.stringify([setOf("L10", "district", 0.9, ps)]) });
  assert.equal(plan.named, undefined);
  assert.equal(plan.parts[0].osm, "r3");
});

test("downtownOrder: a small city's own downtown, bigger than its 2 km², isn't put off (St. Louis)", () => {
  const ps = [{ osm: "dt", centre: [0, 0.005], size: 3.3 }, { osm: "a", centre: [0, 0.02], size: 1 }];
  assert.deepEqual(downtownOrder(ps, [0, 0], 3e5).parts.map((p) => p.osm), ["dt", "a"]);
});
