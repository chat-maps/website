// Golf courses' holes and par, from the holes inside them (issue #155).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { holesOf, holeName, parOf } from "../js/plugins/golf/index.js";
import { fieldsFor, enrichLayer } from "../js/plugins/index.js";
import { prepareCatalog } from "../js/core/catalog.js";
import { emptySpec } from "../js/core/spec.js";
import { interpret } from "../js/core/interpret.js";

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
  assert.deepEqual(got.get(rockway), { holes: 18, par: 72 });
  assert.deepEqual(got.get(range), { holes: 0, par: null });
});

test("par is left out where a hole doesn't say", () => {
  const c = course("Partly", [0, 0, 0.1, 0.1]);
  const got = holesOf([c], [hole(1, 4, [0.01, 0.01]), hole(2, "yes", [0.01, 0.02])]);
  assert.deepEqual(got.get(c), { holes: 2, par: null });
  assert.equal(parOf("4;5"), null);
  assert.equal(parOf(" 3 "), 3);
});

test("par is left out where hole numbers repeat: more than one course in one outline", () => {
  const c = course("Doon Valley", [0, 0, 0.1, 0.1]);
  const holes = [...Array.from({ length: 9 }, (_, i) => hole(i + 1, 4, [0.01, 0.005 * (i + 1)])), ...Array.from({ length: 9 }, (_, i) => hole(i + 1, 3, [0.05, 0.005 * (i + 1)]))];
  assert.deepEqual(holesOf([c], holes).get(c), { holes: 18, par: null });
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
