// Figures from a source plugin's data, said in chat ("renters by
// neighbourhood", "now median rent"): js/core/parse.js reads them from the
// plugins' figures and figureLevels (here the census plugin's), and
// applyActions (js/core/spec.js) adds or recolours the plugin's layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/core/catalog.js";
import { emptySpec, applyActions } from "../js/core/spec.js";
import { parseRequest } from "../js/core/parse.js";
import census, { censusFields } from "../js/plugins/census/index.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const say = (spec, text) => {
  const r = parseRequest(catalog, spec, text);
  return { r, ch: r && applyActions(catalog, spec, r, text) };
};

test("a figure said adds the plugin's layer, coloured by it, at the level said", () => {
  const spec = emptySpec();
  const { r } = say(spec, "median income by census tract");
  assert.deepEqual(r.actions, [{ op: "add", what: "median income", source: { plugin: "census", level: "ct" }, colorBy: "census.hh_income_median" }]);
  assert.equal(spec.layers.length, 1);
  const [l] = spec.layers;
  assert.deepEqual(l.source, { plugin: "census", level: "ct", year: 2021 });
  assert.equal(l.style.colorBy, "census.hh_income_median");
  assert.equal(l.style.shade, true);
  assert.equal(l.label, "median income by census tract");
});

test("what people say, not only the labels: seniors, where people live, walking and cycling", () => {
  const field = (text) => parseRequest(catalog, emptySpec(), text)?.actions.find((a) => a.source)?.colorBy;
  assert.equal(field("where do seniors live"), "census.age_65plus");
  assert.equal(field("population density"), "census.density");
  assert.equal(field("housing affordability"), "census.tenant_shelter30_pct");
  assert.equal(field("walking and cycling commuters"), "census.commute_active");
  assert.equal(field("renters by neighbourhood"), "census.hh_renter");
});

test("the catalog's things win when they say as much: shelters, detached houses, the neighbourhoods", () => {
  const ops = (text) => parseRequest(catalog, emptySpec(), text)?.actions.map((a) => a.osm || a.colorBy);
  assert.deepEqual(ops("shelters"), ["amenity=shelter"]);
  assert.deepEqual(ops("detached houses"), ["building=detached"]);
  assert.ok(!ops("show the neighbourhoods")[0].startsWith("census."));
  assert.equal(ops("shelter costs")[0], "census.tenant_shelter30_pct");
});

test("one figure at a time; a level alone with no census layer isn't understood", () => {
  assert.equal(parseRequest(catalog, emptySpec(), "renters and seniors"), null);
  assert.equal(parseRequest(catalog, emptySpec(), "parks by census tract"), null);
});

test("with a census layer: another figure recolours it, a level moves it, removing names it", () => {
  const spec = emptySpec();
  say(spec, "renters by census tract");
  const id = spec.layers[0].id;
  say(spec, "colour it by median rent instead");
  assert.equal(spec.layers.length, 1);
  assert.equal(spec.layers[0].style.colorBy, "census.rent_median");
  assert.equal(spec.layers[0].label, "median rent by census tract");
  // Dissemination areas aren't out until the manifest says so: tracts, and why.
  const { ch } = say(spec, "by neighbourhood");
  assert.equal(spec.layers[0].source.level, "ct");
  assert.ok(ch.notes.some((n) => /dissemination areas aren't published yet/.test(n)));
  say(spec, "remove the renters");
  assert.equal(spec.layers.some((l) => l.id === id), false);
});

test("blocks: their points, as a heatmap of people; asked for as areas, the points too", () => {
  assert.equal(census.resolveSource({ plugin: "census", level: "db", year: 2021 }).source.level, "points");
  assert.equal(census.resolveSource({ plugin: "census", level: "points", year: 2021 }).note, undefined);
});

test("population density, unless a level is said, is a heatmap; a figure from it moves to areas; and back", () => {
  const spec = emptySpec();
  const state = () => ({ level: spec.layers[0].source.level, heat: spec.layers[0].style.heat, shade: spec.layers[0].style.shade, colorBy: spec.layers[0].style.colorBy });
  say(spec, "population density");
  assert.deepEqual(state(), { level: "points", heat: "census.pop", shade: false, colorBy: "census.density" });
  assert.equal(spec.layers[0].label, "population density by block");
  say(spec, "renters");
  assert.deepEqual(state(), { level: "ct", heat: "", shade: true, colorBy: "census.hh_renter" });
  say(spec, "where people live");
  assert.deepEqual(state(), { level: "points", heat: "census.pop", shade: false, colorBy: "census.density" });
  say(spec, "population density by census tract");
  assert.deepEqual(state(), { level: "ct", heat: "", shade: true, colorBy: "census.density" });
  say(spec, "by block");
  assert.equal(state().heat, "census.pop");
  assert.equal(spec.layers.length, 1);
});

test("walk or bike to work: a figure made of two, a percentage of the same total", () => {
  const fields = censusFields([
    { name: "commute_total", kind: "total", label: "commuters" },
    { name: "commute_walk", kind: "count", of: "commute_total", label: "walk to work" },
    { name: "commute_bike", kind: "count", of: "commute_total", label: "bike to work" },
  ]);
  assert.equal(fields.commute_active.label, "% walk or bike to work");
  const p = { commute_total: 200, commute_walk: 30, commute_bike: 10 };
  assert.equal(fields.commute_active.value({ ...p, commute_active: 40 }), 20);
});
