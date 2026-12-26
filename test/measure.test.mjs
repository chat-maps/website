import { test } from "node:test";
import assert from "node:assert/strict";
import { throughPlugins, popupRows, SKI_RUNS, LIFTS } from "./plugins.helper.mjs";
import { lineLength, geometryArea, measure, formatLength, formatArea } from "../js/shared/measure.js";
import { joinPieces } from "../js/shared/joined.js";
import { summarize } from "../js/map/core/featureinfo.js";

const near = (a, b, tol = 0.005) => assert.ok(Math.abs(a - b) / b < tol, `${a} ≉ ${b}`);

test("lengths and areas from shapes", () => {
  near(lineLength([[0, 0], [0, 1]]), 111195); // a degree of latitude
  near(geometryArea({ type: "Polygon", coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]] }), 1.2364e6);
  const holed = { type: "Polygon", coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]], [[0, 0], [0.005, 0], [0.005, 0.01], [0, 0.01], [0, 0]]] };
  near(geometryArea(holed), 1.2364e6 / 2);
});

test("readable lengths and areas", () => {
  assert.equal(formatLength(847), "850 m");
  assert.equal(formatLength(1234), "1.2 km");
  assert.equal(formatLength(23456), "23 km");
  assert.equal(formatArea(850), "850 m²");
  assert.equal(formatArea(9800), "9,800 m²");
  assert.equal(formatArea(23000), "0.023 km²");
  assert.equal(formatArea(250000), "0.25 km²");
  assert.equal(formatArea(4.1e6), "4.1 km²");
  assert.equal(formatArea(1234e6), "1,234 km²");
});

const way = (id, props, ...coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, ...props }, geometry: { type: "LineString", coordinates: coords } });

test("a run in pieces: the whole's length, its relation's or its pieces' together, the longer", async () => {
  const a = way(1, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [0, 0], [0, 0.01]);
  const b = way(2, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [0, 0.01], [0, 0.02]);
  await throughPlugins([a, b], SKI_RUNS);
  measure(joinPieces({ features: [a, b] }));
  near(a.properties._length, 1112);
  near(a.properties._wholeLength, 2224);
  const rel = { type: "Feature", properties: { "@type": "relation", "@id": 9, type: "route", name: "L'Aity" }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [0, 0.03]]] } };
  const c = way(3, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [0, 0], [0, 0.01]);
  await throughPlugins([rel, c], SKI_RUNS);
  measure(joinPieces({ features: [rel, c] }));
  near(c.properties._wholeLength, 3336);
});

test("the popup: lift facts, run facts, length and area", async () => {
  const rows = (p) => Object.fromEntries(summarize(p).rows.map(([k, v]) => [k, v]));
  const lift = await popupRows({ name: "Rochebrune", aerialway: "chair_lift", "aerialway:duration": "6", "aerialway:capacity": "2400", "aerialway:occupancy": "4", _length: 1534 }, LIFTS);
  assert.equal(lift.duration, "6 min");
  assert.equal(lift.capacity, "2,400 people an hour");
  assert.equal(lift.seats, "4 per chair");
  assert.equal(lift.length, "1.5 km");
  const run = await popupRows({ "piste:name": "L'Aity", "piste:type": "downhill", "piste:difficulty": "intermediate", "piste:grooming": "classic", _pieces: 3, _length: 400, _wholeLength: 2100 }, SKI_RUNS);
  assert.equal(run.difficulty, "Intermediate");
  assert.equal(run.grooming, "groomed");
  assert.equal(run.length, "2.1 km · 3 pieces in OpenStreetMap");
  assert.equal(run.pieces, undefined);
  assert.equal(rows({ leisure: "park", name: "Victoria Park", _area: 23000 }).area, "0.023 km²");
});

test("the popup: a lift's climb and comforts; an unnamed shared stretch names its runs", async () => {
  const rows = (p) => Object.fromEntries(summarize(p).rows.map(([k, v]) => [k, v]));
  const lift = await popupRows({ aerialway: "chair_lift", "aerialway:difference": "412", "aerialway:bubble": "yes", "aerialway:heating": "yes" }, LIFTS);
  assert.equal(lift.vertical, "412 m");
  assert.equal(lift.comfort, "bubble, heated seats");
  const a = way(1, { "piste:name": "La Combe", "piste:difficulty": "intermediate" }, [0, 0], [1, 0]);
  const shared = way(2, { "piste:difficulty": "intermediate" }, [1, 0], [2, 0]);
  const b = way(3, { "piste:name": "La Combe", "piste:difficulty": "intermediate" }, [2, 0], [3, 0]);
  await throughPlugins([a, shared, b], SKI_RUNS);
  measure(joinPieces({ features: [a, shared, b] }));
  assert.equal(rows(shared.properties)["part of"], "La Combe");
  assert.equal(rows(a.properties)["part of"], undefined);
});

test("a relation holding only part of a run doesn't shorten it (Les Combes, Châtel); decimal-comma durations", async () => {
  const rel = { type: "Feature", properties: { "@type": "relation", "@id": 5637087, type: "route", name: "Les Combes" }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [0, 0.001]]] } };
  const a = way(1, { name: "Les Combes", "piste:difficulty": "intermediate" }, [0, 0], [0, 0.01]);
  const b = way(2, { name: "Les Combes", "piste:difficulty": "intermediate" }, [0, 0.01], [0, 0.02]);
  await throughPlugins([rel, a, b], SKI_RUNS);
  measure(joinPieces({ features: [rel, a, b] }));
  near(a.properties._wholeLength, 2224);
  assert.equal((await popupRows({ aerialway: "chair_lift", "aerialway:duration": "5,50" }, LIFTS)).duration, "5.5 min");
  assert.equal((await popupRows({ aerialway: "gondola", "aerialway:duration": "5:30", "aerialway:occupancy": "8" }, LIFTS)).duration, "5.5 min");
  assert.equal((await popupRows({ aerialway: "gondola", "aerialway:occupancy": "8" }, LIFTS)).seats, "8 per cabin");
});

test("measures worked out where a layer was read (#1145): the same, or worked out again", async () => {
  const { measuresOf, presetMeasures } = await import("../js/shared/measure.js");
  const { markSplits, takeSplits, clipToArea, boxPolygon } = await import("../js/shared/area.js");
  const way = (id, name, coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, name }, geometry: { type: "LineString", coordinates: coords } });
  const layer = () => [way(1, "Grand", [[1, 1], [3, 1]]), way(2, "Grand", [[3, 1], [12, 1]]), way(3, "Speed", [[1, 2], [3, 2]]), { type: "Feature", properties: { "@type": "way", "@id": 9 }, geometry: boxPolygon([4, 4, 5, 5]) }];
  const area = [boxPolygon([0, 0, 10, 10])];
  const clean = (fc) => fc.features.map((f) => [f.properties["@id"], f.properties._length ?? null, f.properties._area ?? null, f.properties._wholeLength ?? null]);
  const want = clean(measure(joinPieces(clipToArea({ type: "FeatureCollection", features: layer() }, area))));
  const sent = markSplits(layer(), area);
  const pieces = sent.flatMap((f) => (f._split ? clipToArea({ features: [{ ...f, properties: { ...f.properties } }] }, area).features : [{ ...f, properties: { ...f.properties } }]));
  joinPieces({ features: pieces });
  const measures = measuresOf(pieces);
  const page = structuredClone(sent);
  takeSplits(page, area);
  const fc = joinPieces(clipToArea({ type: "FeatureCollection", features: page, inArea: true }, area));
  presetMeasures(fc, measures);
  assert.deepEqual(clean(measure(fc)), want);
  // Another shape for one (a coarse outline's whole one, in place): measured again.
  fc.features[0].geometry = { type: "LineString", coordinates: [[1, 1], [2, 1]] };
  assert.notDeepEqual(clean(measure(fc)), want);
});
