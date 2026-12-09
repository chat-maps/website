// The census plugin (js/plugins/census/): fields made from the files' own
// descriptions (manifest.json; a cut of it in test/fixtures/census/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import census, { censusFields } from "../js/plugins/census/index.js";
import { fromDoc, toDoc } from "../js/core/mapdoc.js";
import { pluginLayer } from "../js/core/spec.js";

const manifest = JSON.parse(readFileSync(new URL("./fixtures/census/manifest-ct.json", import.meta.url), "utf8"));
const fields = censusFields(manifest.files["census-2021-ct.fgb"].fields);
const tract = { pop: 5000, land_km2: 2.5, households_sample: 2000, hh_renter: 1234, age_median: 41.2, hh_income_median: 78000, lim_at_pct: 9.5, hh_size_avg: 2.1 };

test("a field per figure worth colouring by; totals left out; density from population and land", () => {
  assert.deepEqual(Object.keys(fields).sort(), ["age_median", "density", "hh_income_median", "hh_renter", "hh_size_avg", "lim_at_pct", "pop"]);
  for (const f of Object.values(fields)) assert.equal(f.type, "number");
  assert.equal(fields.density.value(tract), 2000);
  assert.equal(fields.density.value({ pop: 10, land_km2: 0 }), null);
});

test("a count of a total is a percentage of it; suppressed values (null) have none", () => {
  assert.equal(fields.hh_renter.label, "% renter households");
  assert.equal(fields.hh_renter.unit, "%");
  assert.equal(fields.hh_renter.value(tract), 61.7);
  assert.equal(fields.hh_renter.value({ ...tract, hh_renter: null }), null);
  assert.equal(fields.hh_renter.value({ ...tract, households_sample: 0 }), null);
});

test("medians, averages and percentages as they are, the unit in the number rather than the label", () => {
  assert.equal(fields.age_median.value(tract), 41.2);
  assert.equal(fields.hh_income_median.label, "median household income (2020)");
  assert.equal(fields.hh_income_median.format(78000), "$78k");
  assert.equal(fields.hh_income_median.format(1250000), "$1.25M");
  assert.equal(fields.lim_at_pct.label, "low income (LIM-AT)");
  assert.equal(fields.lim_at_pct.unit, "%");
});

test("census layers are shaded, credited, and keep their colour field in saved maps", () => {
  const l = pluginLayer({ plugin: "census", level: "ct", year: 2021 }, { label: "renters" });
  assert.equal(l.style.shade, true);
  l.style.colorBy = "census.hh_renter";
  const back = fromDoc(toDoc({ title: "x", places: [], bbox: null, layers: [l], pins: [] })).layers[0];
  assert.deepEqual([back.source, back.style.colorBy, back.style.shade], [{ plugin: "census", level: "ct", year: 2021 }, "census.hh_renter", true]);
  assert.deepEqual(census.credit([{ properties: { "@type": "way" } }]), []);
  assert.match(census.credit([{ properties: { "@type": "census" } }])[0].name, /Statistics Canada.*Open Government Licence/);
});

test("a level without a file is refused", async () => {
  await assert.rejects(census.features({ bbox: [0, 0, 1, 1], layer: { source: { plugin: "census", level: "db" } } }), /no "db" level/);
});
