// Ski areas that aren't landuse=winter_sports (issue #211): site=piste
// relations' outlines, and one ski area where it's mapped twice.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SKI_AREAS, hullOf, skiAreaShapes } from "../js/map/plugins/skiareas.js";
import { matchRules } from "../js/map/core/rules.js";
import { inArea } from "../js/map/core/area.js";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const f = (id, type, tags, geometry) => ({ type: "Feature", geometry, properties: { "@type": type, "@id": id, ...tags } });
const runs = (x, y) => ({ type: "MultiLineString", coordinates: [[[x, y], [x + 0.01, y + 0.01]], [[x + 0.01, y], [x, y + 0.01]]] });
const none = async () => null;

test("ski areas: drawn ones, site=piste relations and ski hills' grounds", () => {
  const t = matchRules(SKI_AREAS.rules);
  assert.ok(t({ landuse: "winter_sports" }));
  assert.ok(t({ site: "piste" }));
  assert.ok(t({ landuse: "recreation_ground", sport: "skiing;snowboard" }));
  assert.ok(t({ leisure: "sports_centre", sport: "skiing" }));
  assert.ok(!t({ leisure: "sports_centre", sport: "tennis" }));
  assert.ok(!t({ landuse: "recreation_ground" }));
});

test("a site=piste's hull reaches about 50 m past its runs", () => {
  const g = hullOf([[0, 0], [0.01, 0], [0, 0.01], [0.01, 0.01], [0.005, 0.005]]);
  assert.equal(g.type, "Polygon");
  assert.ok(inArea([-0.0004, 0.005], [g]));
  assert.ok(!inArea([-0.0006, 0.005], [g]));
  assert.equal(hullOf([[0, 0], [1, 1], [0, 0]]), null);
});

test("a site=piste gets the boundary file's outline, else a hull round its runs", async () => {
  const outline = square(10, 10, 0.02);
  const got = [];
  const outlineOf = async (osm) => (got.push(osm), osm === "r1" ? outline : null);
  const out = await skiAreaShapes([
    f(1, "relation", { site: "piste", name: "Chicopee", "@incomplete": true }, runs(10, 10)),
    f(2, "relation", { site: "piste", name: "Nakiska" }, runs(20, 20)),
  ], outlineOf);
  assert.deepEqual(got.sort(), ["r1", "r2"]);
  assert.equal(out[0].geometry, outline);
  assert.equal(out[0].properties["@incomplete"], undefined);
  assert.equal(out[1].geometry.type, "Polygon");
  assert.ok(inArea([20.005, 20.005], [out[1].geometry]));
});

test("one ski area where it's mapped twice: the drawn one", async () => {
  const ws = f(1, "way", { landuse: "winter_sports", name: "Mont-Orignal" }, square(0, 0, 0.02));
  const site = f(2, "relation", { site: "piste", name: "Mont-Orignal" }, runs(0.005, 0.005));
  const ground = f(3, "way", { landuse: "recreation_ground", sport: "skiing" }, square(0.001, 0.001, 0.015));
  const elsewhere = f(4, "relation", { site: "piste", name: "Elsewhere" }, runs(5, 5));
  const out = await skiAreaShapes([ws, site, ground, elsewhere], none);
  assert.deepEqual(out.map((x) => x.properties["@id"]), [1, 4]);
});

test("a site=piste's hull gives way to a ski hill's grounds, not the other way", async () => {
  const site = f(2, "relation", { site: "piste" }, runs(0.002, 0.002));
  const ground = f(3, "way", { leisure: "sports_centre", sport: "skiing" }, square(0, 0, 0.015));
  const out = await skiAreaShapes([site, ground], none);
  assert.deepEqual(out.map((x) => x.properties["@id"]), [3]);
});

test("a ski club's lodge, or a ski hill's point, isn't a ski area", async () => {
  const lodge = f(5, "way", { leisure: "sports_centre", sport: "skiing", building: "yes" }, square(0, 0, 0.001));
  const point = f(6, "node", { leisure: "sports_centre", sport: "skiing" }, { type: "Point", coordinates: [3, 3] });
  assert.deepEqual(await skiAreaShapes([lodge, point], none), []);
});
