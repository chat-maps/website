// Number fields (js/map/plugins/index.js): coloured by ranges worked out from the values drawn.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./sourceplugin.helper.mjs";
import { quantileBreaks, fitFields, classOf, classesPresent, applyStyleFields, colorables, fieldPalette, NO_DATA, NUMBER_COLORS, numberShown } from "../js/map/plugins/index.js";
import { fetchLayer } from "../js/map/core/data.js";
import { pluginLayer } from "../js/map/core/spec.js";
import { summarize } from "../js/map/core/featureinfo.js";

const field = (extra = {}) => { const f = { type: "number", key: "t.x", prop: "_t.x", label: "x", ...extra }; f.shown = (v) => numberShown(f, v); return f; };
const feats = (values) => values.map((x, i) => ({ type: "Feature", properties: { "@id": i, ...(x === undefined ? {} : { "_t.x": x }) }, geometry: null }));

test("quantileBreaks: about as many values in each range; ties stay together", () => {
  assert.deepEqual(quantileBreaks([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5), [2, 4, 6, 8, 10]);
  assert.deepEqual(quantileBreaks([5, 1, 3], 5), [1, 3, 5]); // fewer values than ranges
  assert.deepEqual(quantileBreaks([1, 1, 1, 1, 2], 5), [1, 2]);
  assert.deepEqual(quantileBreaks([null, NaN, 4], 5), [4]);
  assert.deepEqual(quantileBreaks([], 5), []);
});

test("a number field's classes: a range each, labelled and coloured low to high, then no data", () => {
  const [f] = fitFields([field({ unit: "%" })], feats([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, null, undefined]));
  assert.deepEqual(f.classes.map((c) => c.label), ["10%–20%", "30%–40%", "50%–60%", "70%–80%", "90%–100%", "no data"]);
  assert.deepEqual(f.classes.map((c) => c.color), [...NUMBER_COLORS, NO_DATA.color]);
  assert.equal(classOf(f, { "_t.x": 35 }).label, "30%–40%");
  assert.equal(classOf(f, { "_t.x": 10 }).label, "10%–20%");
  assert.equal(classOf(f, { "_t.x": 500 }).label, "90%–100%"); // beyond the drawn values: the top range
  assert.equal(classOf(f, { "_t.x": null }), NO_DATA);
  assert.equal(classOf(f, {}), NO_DATA);
});

test("ranges come from the features drawn, not those outside the area or hidden", () => {
  const fs = feats([1, 2, 1000, 2000]);
  fs[2].properties._outside = true;
  fs[3].properties._hidden = true;
  assert.deepEqual(fitFields([field()], fs)[0].breaks, [1, 2]);
});

test("format makes the ranges' text; a range of one value is one number; few ranges spread over the colours", () => {
  const [f] = fitFields([field({ format: (v) => `$${v / 1000}k` })], feats([62000, 78000]));
  assert.deepEqual(f.classes.map((c) => c.label), ["$62k", "$78k", "no data"]);
  assert.deepEqual(f.classes.map((c) => c.color), [NUMBER_COLORS[0], NUMBER_COLORS[4], NO_DATA.color]);
  const [g] = fitFields([field({ bins: 2 })], feats([1.234, 5.678, 9.1011, 12.3456]));
  assert.deepEqual(g.classes.map((c) => c.label), ["1.23–5.68", "9.1–12.3", "no data"]);
});

test("fields that aren't numbers are left as they are", () => {
  const other = { key: "t.y", prop: "_t.y", classes: [{ value: "a", label: "A" }] };
  assert.equal(fitFields([other], feats([1]))[0], other);
});

test("a plugin layer coloured by a number field: colours, legend and popup", async () => {
  const l = pluginLayer({ plugin: "testsource", level: "da" }, { label: "renters" });
  l.style.colorBy = "testsource.share";
  assert.ok(colorables(l).some((f) => f.key === "testsource.share"));
  assert.deepEqual(fieldPalette("testsource.share"), [...NUMBER_COLORS, NO_DATA.color]);
  // A1: 300 of 500 (60%); A2: 200 of 800 (25%); A3: no figure.
  const { geojson, fields } = await fetchLayer(l, [-123.4, 48.4, -123.1, 48.7]);
  const fitted = fitFields(fields, geojson.features);
  applyStyleFields(geojson, l.style, fitted);
  const byId = Object.fromEntries(geojson.features.map((f) => [f.properties["@id"], f.properties]));
  assert.deepEqual([byId.A1._c, byId.A2._c, byId.A3._c], [NUMBER_COLORS[4], NUMBER_COLORS[0], NO_DATA.color]);
  const share = fitted.find((f) => f.key === "testsource.share");
  assert.deepEqual(classesPresent(geojson, share).map((c) => [c.label, c.n]), [["25%", 1], ["60%", 1], ["no data", 1]]);
  const rows = (p) => summarize(p, { fields: fitted }).rows.map(([k, v]) => `${k}: ${v}`);
  assert.ok(rows(byId.A1).includes("% renters: 60%"), rows(byId.A1).join("; "));
  assert.ok(rows(byId.A3).includes("% renters: no data"), rows(byId.A3).join("; "));
});
