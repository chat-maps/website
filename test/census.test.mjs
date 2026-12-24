// The census plugin (js/map/plugins/census/): fields made from the files' own
// descriptions (manifest.json; a cut of it in test/fixtures/census/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import census, { censusFields, censusSummary } from "../js/map/plugins/census/index.js";
import { fromDoc, toDoc } from "../js/map/core/mapdoc.js";
import { pluginLayer } from "../js/map/core/spec.js";

const manifest = JSON.parse(readFileSync(new URL("./fixtures/census/manifest-ct.json", import.meta.url), "utf8"));
const fields = censusFields(manifest.files["census-2021-ct.fgb"].fields);
const tract = { pop: 5000, land_km2: 2.5, households_sample: 2000, hh_renter: 1234, age_median: 41.2, hh_income_median: 78000, lim_at_pct: 9.5, hh_size_avg: 2.1 };

test("a field per figure worth colouring by; totals left out; density from population and land", () => {
  assert.deepEqual(Object.keys(fields).sort(), ["age_median", "csd", "density", "hh_income_median", "hh_renter", "hh_size_avg", "lim_at_pct", "pop"]);
  for (const [k, f] of Object.entries(fields)) assert.equal(f.type, k === "csd" ? undefined : "number");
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

// Tracts as drawn, with their figures (values made up).
const tracts = [
  { pop: 4000, households: 1800, land_km2: 1, households_sample: 1800, hh_renter: 900, hh_income_median: 60000, lim_at_pct: 10 },
  { pop: 6000, households: 2200, land_km2: 3, households_sample: 2200, hh_renter: 1100, hh_income_median: 90000, lim_at_pct: 20 },
  { pop: 500, households: 200, land_km2: 0.5, households_sample: 200, hh_renter: null, hh_income_median: null, lim_at_pct: null },
].map((p, i) => ({ type: "Feature", properties: { "@type": "census", "@id": `T${i}`, ...p }, geometry: null }));
const ctLayer = { source: { plugin: "census", level: "ct", year: 2021 }, style: {} };
const summary = (key) => censusSummary(tracts, { layer: ctLayer, colorBy: key ? { ...fields[key], key: `census.${key}`, prop: `_census.${key}` } : null }).map((l) => l.text);

test("summary: people and households over the tracts drawn", () => {
  assert.deepEqual(summary(null), ["10,500 people · 4,200 households"]);
  assert.match(censusSummary(tracts, { layer: ctLayer }).at(0).why, /3 census tracts drawn/);
  assert.deepEqual(censusSummary([], { layer: ctLayer }), []);
});

test("summary: a percentage over all the tracts is counts over totals, leaving out those withheld", () => {
  assert.deepEqual(summary("hh_renter").at(1), "50% renter households overall"); // 2000 / 4000, not the 200 withheld
  assert.match(censusSummary(tracts, { layer: ctLayer, colorBy: { ...fields.hh_renter } }).at(1).why, /1 census tract without it/);
  assert.equal(summary("density").at(1), "2,333 people per km² overall"); // 10,500 people / 4.5 km² (density is never withheld)
});

test("summary: a median only by tract (its range); a percentage without a total, as a range too", () => {
  assert.equal(summary("hh_income_median").at(1), "median household income (2020): $60k to $90k by census tract");
  assert.equal(summary("lim_at_pct").at(1), "low income (LIM-AT): 10% to 20% by census tract");
});

test("level choices: the levels with a file, and the layer's own", () => {
  assert.deepEqual(census.sourceChoices(ctLayer)[0].choices.map((c) => c.value), ["ct"]);
  assert.match(census.emptyNote(ctLayer), /no census tracts here.*cities/);
});

test("figures are in topics, for the colour-by list's headings: the file's own group, else by name", () => {
  assert.equal(fields.hh_renter.group, "Housing");
  assert.equal(fields.hh_income_median.group, "Income");
  assert.equal(fields.density.group, "People");
  const own = censusFields([{ name: "hh_renter", kind: "count", of: "households_sample", label: "renter households", group: "Tenure" }, { name: "households_sample", kind: "total", label: "households" }]);
  assert.equal(own.hh_renter.group, "Tenure");
  // In topic order: people first.
  assert.equal(Object.values(fields).find((f) => f.colorBy).group, "People");
});

test("a level the manifest lacks falls back to tracts, said; before it's read, every level is taken to be out", () => {
  assert.deepEqual(census.resolveSource({ plugin: "census", level: "da", year: 2021 }), { source: { plugin: "census", level: "da", year: 2021 } });
  assert.equal(census.defaultSource().level, "da");
});

test("level choices: areas to shade by are tracts or dissemination areas, never blocks; a blocks layer has none", async () => {
  // The manifest read as a layer's features are: tracts, dissemination areas and blocks' points out.
  const real = globalThis.fetch;
  const files = { "census-2021-ct.fgb": { level: "ct", fields: [] }, "census-2021-da.fgb": { level: "da", fields: [] }, "census-2021-db-points.fgb": { level: "db", fields: [] } };
  globalThis.fetch = async (url) => (String(url).endsWith("manifest.json") ? new Response(JSON.stringify({ files })) : Promise.reject(new Error("offline")));
  try {
    await census.features({ bbox: [0, 0, 1, 1], layer: { source: { plugin: "census", level: "ct", year: 2021 } } }).catch(() => {});
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(census.sourceChoices(ctLayer)[0].choices.map((c) => c.value), ["da", "ct"]);
  assert.deepEqual(census.sourceChoices({ source: { plugin: "census", level: "points", year: 2021 } }), []);
});

test("census money: rounded before the unit is picked ($999,990 is $1M, not $1,000k)", () => {
  const f = censusFields([{ name: "dwelling_value", kind: "median", label: "median dwelling value ($)" }]).dwelling_value;
  assert.equal(f.format(999990), "$1M");
  assert.equal(f.format(62400), "$62.4k");
});
