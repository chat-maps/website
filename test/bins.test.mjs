// Tests for how a layer coloured by a number cuts it into ranges: js/map/plugins/index.js
// (equalBreaks, fitFields), js/map/core/bins.js (the chat), js/map/core/spec.js, js/map/core/mapdoc.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { equalBreaks, fitFields } from "../js/map/plugins/index.js";
import { binsRequest } from "../js/map/core/bins.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { toDoc, fromDoc } from "../js/map/core/mapdoc.js";

test("equal steps are a tidy width over the values", () => {
  assert.deepEqual(equalBreaks([0, 17, 55, 100]), { start: 0, tops: [20, 40, 60, 80, 100] });
  assert.deepEqual(equalBreaks([14, 50, 100]), { start: 0, tops: [20, 40, 60, 80, 100] });
  assert.deepEqual(equalBreaks([31000, 62000, 140000]), { start: 25000, tops: [50000, 75000, 100000, 125000, 150000] });
  assert.deepEqual(equalBreaks([0.2, 0.5, 0.9], 5, { exact: false }), { start: 0.2, tops: [0.4, 0.6, 0.8, 1] }, "no count asked for: tidy, up to 5");
  assert.deepEqual(equalBreaks([3, 3]), { start: 3, tops: [3] });
  assert.deepEqual(equalBreaks([]), { start: 0, tops: [] });
  // Exactly as many as asked: tidy if a tidy width makes that many, else an even split.
  assert.deepEqual(equalBreaks([0, 55, 100], 4).tops, [25, 50, 75, 100]);
  assert.deepEqual(equalBreaks([0, 55, 100], 10).tops, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(equalBreaks([0, 55, 100], 2).tops, [50, 100]);
  assert.deepEqual(equalBreaks([0, 55, 100], 3).tops.map((x) => +x.toFixed(1)), [33.3, 66.7, 100]);
  // Percentages from 0, so a colour is the same share anywhere; the top still follows the values.
  assert.deepEqual(equalBreaks([14, 50, 100], 3, { zero: true }).tops.map((x) => +x.toFixed(1)), [33.3, 66.7, 100]);
  assert.deepEqual(equalBreaks([14, 50, 100], 3).tops.map((x) => +x.toFixed(1)), [42.7, 71.3, 100], "other figures: from near the lowest");
  assert.deepEqual(equalBreaks([1.2, 6, 14.2], 3, { zero: true }), { start: 0, tops: [5, 10, 15] });
  for (let n = 2; n <= 10; n++) for (const v of [[0, 55, 100], [14, 100], [31000, 140000], [0.2, 0.9], [1, 1234]]) {
    const { start, tops } = equalBreaks(v, n);
    assert.equal(tops.length, n, `${n} ranges over ${v}`);
    assert.ok(start <= Math.min(...v) && tops.at(-1) >= Math.max(...v), `${n} ranges cover ${v}`);
  }
});

test("a number field's ranges: quantiles unless the layer says equal steps; a count of them", () => {
  const f = { key: "census.x", prop: "_x", type: "number", unit: "%" };
  const feats = [0, 4, 17, 22, 35, 58, 61, 79, 95, 100].map((x) => ({ properties: { _x: x } }));
  const labels = (bins) => fitFields([f], feats, bins)[0].classes.map((c) => c.label);
  assert.deepEqual(labels(), ["0%–4%", "17%–22%", "35%–58%", "61%–79%", "95%–100%", "no data"]);
  assert.deepEqual(labels({ method: "equal" }), ["0%–20%", "20%–40%", "40%–60%", "60%–80%", "80%–100%", "no data"]);
  assert.deepEqual(labels({ method: "quantile", count: 2 }), ["0%–35%", "58%–100%", "no data"]);
  assert.deepEqual(labels({ method: "equal", count: 3 }), ["0%–33.3%", "33.3%–66.7%", "66.7%–100%", "no data"]);
  const fromLow = [14, 30, 50, 71, 100].map((x) => ({ properties: { _x: x } }));
  assert.deepEqual(fitFields([f], fromLow, { method: "equal", count: 3 })[0].classes.map((c) => c.label), ["0%–33.3%", "33.3%–66.7%", "66.7%–100%", "no data"], "a percentage from 0");
  // More ranges than the palette's colours: blends between them, low to high.
  const ten = fitFields([f], feats, { method: "equal", count: 10 })[0].classes;
  assert.equal(ten.length, 11);
  assert.equal(new Set(ten.map((c) => c.color)).size, 11);
  assert.deepEqual([ten[0].color, ten[9].color], ["#fde725", "#440154"]);
});

const L = (id, colorBy) => ({ layer: { id, style: { colorBy } }, fields: [{ key: "census.renters", type: "number" }, { key: "census.where", type: "text" }] });

test("the chat: equal steps, quantiles, a count; only for a layer coloured by a number", () => {
  const one = [L("L1", "census.renters")];
  assert.deepEqual(binsRequest("use equal steps", one), { layer: "L1", method: "equal" });
  assert.deepEqual(binsRequest("evenly spaced intervals please", one), { layer: "L1", method: "equal" });
  assert.deepEqual(binsRequest("show quintiles", one), { layer: "L1", method: "quantile", count: 5 });
  assert.deepEqual(binsRequest("deciles", one), { layer: "L1", method: "quantile", count: 10 });
  assert.deepEqual(binsRequest("same number in each", one), { layer: "L1", method: "quantile" });
  assert.deepEqual(binsRequest("7 ranges", one), { layer: "L1", count: 7 });
  assert.deepEqual(binsRequest("make it three equal bins", one), { layer: "L1", method: "equal", count: 3 });
  assert.equal(binsRequest("12 bins", one), null, "at most 10");
  assert.equal(binsRequest("add parks", one), null);
  assert.equal(binsRequest("use equal steps", [L("L1", "census.where"), L("L2", "")]), null, "no layer coloured by a number");
  const two = [L("L1", "census.renters"), L("L2", "census.renters")];
  assert.equal(binsRequest("equal steps", two).layer, "L2", "the newest");
  assert.equal(binsRequest("equal steps", two, ["L1"]).layer, "L1", "the one the last message changed");
});

test("said in chat: the layer's ranges change and are drawn again; saved with the map", async () => {
  const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
  const spec = emptySpec();
  spec.layers.push({ id: "L1", label: "% renters", source: { plugin: "census", year: 2021, level: "da" }, tags: {}, style: { colorBy: "census.renters" } });
  const fields = () => [{ key: "census.renters", type: "number" }];
  const fetch = async () => new Response("", { status: 404 });
  const out = await interpret({ catalog, spec, text: "use equal steps", fetch, fields });
  assert.equal(out.by, "parser");
  assert.deepEqual(spec.layers[0].style.bins, { method: "equal" });
  assert.deepEqual([...out.changes.refilter], ["L1"]);
  assert.deepEqual(out.changes.notes, ["L1: ranges of the same width"]);
  await interpret({ catalog, spec, text: "7 ranges", fetch, fields });
  assert.deepEqual(spec.layers[0].style.bins, { method: "equal", count: 7 }, "the method stays");
  const saved = toDoc(spec).layers[0].style.bins;
  assert.deepEqual(saved, { method: "equal", count: 7 });
  await interpret({ catalog, spec, text: "back to quantiles", fetch, fields });
  assert.deepEqual(spec.layers[0].style.bins, { method: "quantile", count: 7 });
});

test("a saved map's bins: kept when sound, dropped when not or the usual", () => {
  const open = (bins) => fromDoc({ v: 3, layers: [{ id: "L1", tags: { amenity: "cafe" }, style: { bins } }] }).layers[0].style.bins;
  assert.deepEqual(open({ method: "equal", count: 4 }), { method: "equal", count: 4 });
  assert.deepEqual(open({ method: "equal", count: 40 }), { method: "equal" });
  assert.deepEqual(open({ method: "jenks" , count: 3 }), { method: "quantile", count: 3 });
  assert.equal(open({ method: "quantile" }), undefined);
  assert.equal(open("equal"), undefined);
});
