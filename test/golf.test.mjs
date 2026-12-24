// Golf courses' holes and par, from the holes inside them (issue #155).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { holesOf, holeName, parOf, summaryOf, sizeOf, coursesOf } from "../js/map/plugins/golf/index.js";
import { fieldsFor, enrichLayer } from "../js/map/plugins/index.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
let id = 0;
const box = ([w, s, e, n]) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const course = (name, b) => ({ type: "Feature", properties: { "@type": "way", "@id": ++id, leisure: "golf_course", name }, geometry: { type: "Polygon", coordinates: [box(b)] } });
const hole = (ref, par, [x, y]) => ({ type: "Feature", properties: { "@type": "way", "@id": ++id, golf: "hole", ref: String(ref), par: String(par) }, geometry: { type: "LineString", coordinates: [[x, y], [x + 0.001, y], [x + 0.002, y]] } });

test("a course's holes and par are those inside it; a range has none", () => {
  const rockway = course("Rockway", [0, 0, 0.1, 0.1]);
  const range = course("The Range", [0.2, 0, 0.3, 0.1]);
  const holes = Array.from({ length: 18 }, (_, i) => hole(i + 1, [4, 3, 5][i % 3], [0.01, 0.005 * (i + 1)]));
  const got = holesOf([rockway, range], [...holes, hole(1, 4, [0.5, 0.5])]); // (one elsewhere)
  assert.deepEqual(got.get(rockway), { holes: 18, par: 72, courses: [], range: false });
  assert.deepEqual(got.get(range), { holes: 0, par: null, courses: [], range: false });
});

test("par is left out where a hole doesn't say", () => {
  const c = course("Partly", [0, 0, 0.1, 0.1]);
  const got = holesOf([c], [hole(1, 4, [0.01, 0.01]), hole(2, "yes", [0.01, 0.02])]);
  assert.equal(got.get(c).par, null);
  assert.equal(parOf("4;5"), null);
  assert.equal(parOf(" 3 "), 3);
});

test("par is left out where hole numbers repeat: more than one course in one outline", () => {
  const c = course("Doon Valley", [0, 0, 0.1, 0.1]);
  const holes = [...Array.from({ length: 9 }, (_, i) => hole(i + 1, 4, [0.01, 0.005 * (i + 1)])), ...Array.from({ length: 9 }, (_, i) => hole(i + 1, 3, [0.05, 0.005 * (i + 1)]))];
  assert.deepEqual(holesOf([c], holes).get(c), { holes: 18, par: null, courses: [], range: false });
});

test("a hole with no name is named for its number and par", () => {
  assert.equal(holeName({ golf: "hole", ref: "7", par: "4" }), "Hole 7 · par 4");
  assert.equal(holeName({ golf: "hole", ref: "7" }), "Hole 7");
  assert.equal(holeName({ golf: "hole", ref: "7", par: "4", name: "Tamarack" }), null);
});

test("a golf course layer gets its holes, par and a line under its name", async () => {
  const c = course("Rockway", [0, 0, 0.1, 0.1]);
  const holes = [hole(1, 4, [0.01, 0.01]), hole(2, 3, [0.01, 0.02])];
  const layer = { id: "L1", label: "golf courses", tags: { leisure: "golf_course" }, style: {} };
  await enrichLayer([c], layer, { bbox: [0, 0, 0.1, 0.1], osm: async () => holes });
  const p = c.properties;
  assert.equal(p["_golf.holes"], 2);
  assert.equal(p["_golf.par"], 7);
  assert.equal(p["_golf.summary"], "2 holes · par 7");
  assert.equal(p["_golf.mapped"], "yes");
});

test("'only holes mapped' on golf courses is a filter", async () => {
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  const spec = emptySpec();
  await say(spec, "golf courses");
  await say(spec, "only holes mapped");
  assert.deepEqual(spec.layers[0].where, [{ field: "golf.mapped", op: "in", value: ["yes"] }]);
});

test("a class's other words work in the chat: 'hide the driving ranges', 'just the driving ranges'", async () => {
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  const a = emptySpec();
  await say(a, "golf courses");
  await say(a, "hide the driving ranges");
  assert.deepEqual(a.layers[0].where, [{ field: "golf.mapped", op: "in", value: ["yes"] }]);
  const b = emptySpec();
  await say(b, "golf courses");
  await say(b, "just the driving ranges");
  assert.deepEqual(b.layers[0].where, [{ field: "golf.mapped", op: "in", value: ["no"] }]);
});

test("a facility's courses, where its holes name them: each one's holes and par", () => {
  const c = course("Three loops", [0, 0, 0.1, 0.1]);
  const on = (name, f) => ((f.properties["golf:course:name"] = name), f);
  const holes = [
    ...Array.from({ length: 9 }, (_, i) => on("Red", hole(i + 1, 4, [0.01, 0.005 * (i + 1)]))),
    ...Array.from({ length: 9 }, (_, i) => on("White", hole(i + 1, i ? 4 : 3, [0.05, 0.005 * (i + 1)]))),
  ];
  const got = holesOf([c], holes).get(c);
  assert.equal(got.holes, 18);
  assert.equal(got.par, null);
  assert.deepEqual(got.courses, [{ name: "Red", holes: 9, par: 36 }, { name: "White", holes: 9, par: 35 }]);
  assert.equal(summaryOf(got), "18 holes · Red 9, par 36 · White 9, par 35");
  // One course named: as if it weren't.
  const one = holesOf([c], holes.slice(0, 9)).get(c);
  assert.equal(one.par, 36);
  assert.equal(summaryOf(one), "9 holes · par 36");
});

test("a driving range inside a course; one outside isn't its", () => {
  const c = course("With a range", [0, 0, 0.1, 0.1]);
  const d = course("Without", [0.2, 0, 0.3, 0.1]);
  const range = { type: "Feature", properties: { "@type": "way", golf: "driving_range" }, geometry: { type: "Polygon", coordinates: [box([0, 0, 0.02, 0.02])] } }; // (corners on the course's edge)
  const got = holesOf([c, d], [range, { type: "Feature", properties: { golf: "driving_range" }, geometry: { type: "Point", coordinates: [0.5, 0.5] } }]);
  assert.equal(got.get(c).range, true);
  assert.equal(got.get(d).range, false);
});

test("a course's size, as golfers say it", () => {
  assert.deepEqual([0, 4, 9, 12, 18, 27, 36].map(sizeOf), [undefined, "other", "9", "other", "18", "27", "27"]);
});

test("'only courses with a driving range' and 'hide courses with a driving range' are filters", async () => {
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  for (const [text, value] of [["only courses with a driving range", ["yes"]], ["hide courses with a driving range", ["no"]], ["only courses without a driving range", ["no"]]]) {
    const spec = emptySpec();
    await say(spec, "golf courses");
    await say(spec, text);
    assert.deepEqual(spec.layers[0].where, [{ field: "golf.range", op: "in", value }], text);
  }
});

test("a golf holes layer: each hole's course under its name, and its par", async () => {
  const rockway = course("Rockway", [0, 0, 0.1, 0.1]);
  const inner = course("Rockway Nine", [0, 0, 0.03, 0.03]); // (the smaller one, where two overlap)
  const a = hole(7, 4, [0.05, 0.05]), b = hole(2, 3, [0.01, 0.01]), c = hole(1, "yes", [0.5, 0.5]);
  b.properties["golf:course:name"] = "Short";
  assert.deepEqual([...coursesOf([a, b, c], [rockway, inner]).values()], ["Rockway", "Rockway Nine · Short", null]);
  const layer = { id: "L2", label: "golf holes", tags: { golf: "hole" }, style: {} };
  await enrichLayer([a, b, c], layer, { bbox: [0, 0, 1, 1], osm: async () => [rockway, inner] });
  assert.equal(a.properties["_golfholes.course"], "Rockway");
  assert.equal(a.properties["_golfholes.par"], 4);
  assert.equal(c.properties["_golfholes.par"], undefined);
});

test("'only par 3 holes' on golf holes is a filter", async () => {
  const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  const spec = emptySpec();
  await say(spec, "golf holes");
  await say(spec, "only par 3 holes");
  assert.deepEqual(spec.layers[0].where, [{ field: "golfholes.par", op: ">=", value: 3 }, { field: "golfholes.par", op: "<=", value: 3 }]);
});
