// Dot density (js/map/core/dots.js) and census figures as dots
// (js/map/plugins/census/dots.js): placement, sets, chat words, legend, saved maps. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeDots, perDot, dotLevels, levelOf, levelAt, dotShown, perAt } from "../js/map/core/dots.js";
import { inside } from "../js/map/core/scatter.js";
import { DOT_SETS, setCounts, dotSetIn, dotFields, perDotText } from "../js/map/plugins/census/dots.js";
import census, { censusSummary } from "../js/map/plugins/census/index.js";
import { pluginLayer, emptySpec } from "../js/map/core/spec.js";
import { fromDoc, toDoc } from "../js/map/core/mapdoc.js";
import { legendSubRows, subRowKind, swatchSVG, swatchColors, buildSVG } from "../js/map/core/svg.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { interpret } from "../js/map/core/interpret.js";
import { localPlacesFetch } from "../tools/local-places.mjs";

// A square about `km` across, its south-west corner at [x, y].
const square = (x, y, km) => {
  const dx = km / 73.9, dy = km / 110.57;
  return { type: "Polygon", coordinates: [[[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy], [x, y]]] };
};

test("perDot: a round number, about the total over the dots wanted", () => {
  assert.deepEqual([500, 10000, 15000, 60000, 180000, 1.2e6].map((t) => perDot(t, 10000)), [1, 1, 2, 10, 20, 200]);
});

test("dot levels: fitted to the whole box, then fewer per dot each zoom in, down to 1, within the most dots", () => {
  // Toronto's commuters (~760,000) over a box ~45 km wide.
  const toronto = [-79.64, 43.58, -79.11, 43.86];
  const t = dotLevels(760000, toronto);
  assert.deepEqual(t.levels, [100, 50, 20, 10]);
  assert.ok(t.zoom >= 10 && t.zoom <= 11, `the zoom that shows it whole: ${t.zoom}`);
  assert.deepEqual(dotLevels(49000, [-123.4, 48.40, -123.31, 48.45]).levels, [10, 5, 2, 1]);
  assert.deepEqual(dotLevels(3000, [-123.4, 48.40, -123.31, 48.45]).levels, [1], "few: one each, at every zoom");
  assert.deepEqual(dotLevels(5e6, toronto).levels, [1000, 500, 200, 100], "at most 100,000 dots");
  // A dot made at the finest (10) is among the coarsest's (100) one time in ten.
  const lv = Array.from({ length: 10000 }, (_, i) => levelOf((i + 0.5) / 10000, [100, 50, 20, 10]));
  assert.deepEqual([0, 1, 2, 3].map((k) => lv.filter((x) => x === k).length), [1000, 1000, 3000, 5000]);
  assert.deepEqual([9, 10, 11, 12, 13, 16].map((z) => levelAt(z, 10, 4)), [0, 0, 1, 2, 3, 3]);
  const p = { _lv: 2, lvs: [100, 50, 20, 10], zf: 10 };
  assert.deepEqual([10, 11, 12, null].map((z) => dotShown(p, z)), [false, false, true, true]);
  assert.deepEqual([10, 11.5, 14, null].map((z) => perAt({ features: [{ properties: p }] }, z)), [100, 50, 10, 100]);
});

test("makeDots: one per so many, in the area's blocks by their weight, the same each time, groups mixed", () => {
  const big = square(-123.36, 48.43, 0.5), small = square(-123.35, 48.43, 0.1), park = square(-123.37, 48.43, 2);
  const areas = [{ id: "A", geometry: park, counts: { owner: 500, renter: 300, none: 0 } }];
  const blocks = new Map([["A", [{ geometry: big, weight: 900 }, { geometry: small, weight: 100 }, { geometry: square(-123.34, 48.43, 0.1), weight: 0 }]]]);
  const dots = makeDots(areas, blocks, 10);
  const n = (g) => dots.filter((d) => d.properties.group === g).length;
  assert.deepEqual([n("owner"), n("renter"), n("none")], [50, 30, 0]);
  assert.ok(dots.every((d) => inside(d.geometry.coordinates, big) || inside(d.geometry.coordinates, small)), "only in the populated blocks, not anywhere in the area");
  const inSmall = dots.filter((d) => inside(d.geometry.coordinates, small)).length;
  assert.ok(inSmall > 0 && inSmall < 20, `about a tenth in the block with a tenth of the people: ${inSmall}`);
  assert.deepEqual(makeDots(areas, blocks, 10), dots, "seeded: dots don't move between reloads");
  // Mixed: the last few aren't all one group.
  assert.equal(new Set(dots.slice(-10).map((d) => d.properties.group)).size, 2);
  assert.equal(dots[0].properties.area, "A");
});

test("makeDots: what's left over a dot comes at its odds; an area with no blocks gets its dots anywhere in it", () => {
  const area = square(-123.36, 48.43, 1);
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `A${i}`, geometry: area, counts: { renter: 3 } }));
  const dots = makeDots(many, new Map(), 5);
  assert.ok(dots.length > 200 && dots.length < 280, `3 renters at 5 a dot: a dot about 3 times in 5 (${dots.length} of 400)`);
  assert.ok(dots.every((d) => inside(d.geometry.coordinates, area)));
});

test("setCounts: groups added up, or what's left of a total; withheld figures leave the area out", () => {
  assert.deepEqual(setCounts(DOT_SETS.tenure, { hh_owner: 70, hh_renter: 330 }), { owner: 70, renter: 330 });
  assert.deepEqual(setCounts(DOT_SETS.age, { age_0_14: 10, age_15_19: 5, age_20_34: 20, age_35_49: 15, age_50_64: 15, age_65plus: 30 }), { "0_14": 10, "15_34": 25, "35_64": 30, "65plus": 30 });
  assert.deepEqual(setCounts(DOT_SETS.origins, { pop_sample: 1000, immigrants: 300, immigrants_recent: 50, non_permanent: 20 }), { born_here: 680, earlier: 250, recent: 50, non_permanent: 20 });
  assert.equal(setCounts(DOT_SETS.tenure, { hh_owner: 70, hh_renter: null }), null);
  assert.equal(setCounts(DOT_SETS.tenure, { hh_owner: 70 }), null);
  // Every group's fields are in the census file's.
  const manifest = ["hh_owner", "hh_renter", "commute_car", "commute_transit", "commute_walk", "commute_bike", "age_0_14", "age_15_19", "age_20_34", "age_35_49", "age_50_64", "age_65plus", "dwell_detached", "dwell_semi", "dwell_row", "dwell_duplex", "dwell_apt_low", "dwell_apt5plus", "hh_1person", "hh_couple_kids", "hh_one_parent", "households", "pop_sample", "immigrants", "immigrants_recent", "non_permanent", "pop_lang", "mother_french", "mother_other", "built_pre1961", "built_1961_2000", "built_2001plus", "pop"];
  for (const [key, set] of Object.entries(DOT_SETS)) {
    for (const g of set.groups) for (const k of [...(g.add || []), g.rest, ...(g.minus || [])].filter(Boolean)) assert.ok(manifest.includes(k), `${key}: ${k}`);
    assert.ok(manifest.includes(set.weight), `${key}: weight ${set.weight}`);
  }
});

test("dotSetIn: only when dots are asked for; the longest words said", () => {
  assert.equal(dotSetIn("renters and owners as dots"), "tenure");
  assert.equal(dotSetIn("dot density map of how people get to work"), "commute");
  assert.equal(dotSetIn("show age groups with dots"), "age");
  assert.equal(dotSetIn("a dot map of housing types"), "dwelling");
  assert.equal(dotSetIn("immigrants and canadian-born as dots"), "origins");
  assert.equal(dotSetIn("mother tongue dots"), "language");
  assert.equal(dotSetIn("renters as dots"), "tenure");
  assert.equal(dotSetIn("renters and owners"), null, "no dots asked for: a figure as usual");
  assert.equal(dotSetIn("parks as dots"), null);
});

test("a dots layer: small dots in its groups' colours, a legend saying what a dot is, kept in saved maps", () => {
  const l = pluginLayer({ plugin: "census", level: "dots", set: "tenure", year: 2021 }, { label: "renters and owners (dots)" });
  assert.equal(l.style.dots, true);
  assert.equal(l.style.colorBy, "census.dot");
  const back = fromDoc(JSON.parse(JSON.stringify(toDoc({ title: "x", places: [], bbox: null, layers: [l], pins: [] })))).layers[0];
  assert.deepEqual([back.source, back.style.dots, back.style.colorBy], [{ plugin: "census", level: "dots", set: "tenure", year: 2021 }, true, "census.dot"]);
  const fields = Object.entries(dotFields("tenure")).map(([name, f]) => ({ ...f, key: `census.${name}`, prop: `_census.${name}` }));
  const dot = (g, _lv, x) => ({ type: "Feature", geometry: { type: "Point", coordinates: [x, 0] }, properties: { "_census.dot": g, "_c": g === "owner" ? "#2563eb" : "#f97316", per: 5, _lv, lvs: [20, 10, 5], zf: 12 } });
  const fc = { type: "FeatureCollection", features: [dot("owner", 0, 0), dot("renter", 0, 0.001), dot("renter", 2, 0.002)] };
  const rows = legendSubRows(l.style, fc, fields, 12);
  assert.deepEqual(rows.map((r) => r.label), ["owners", "renters", "1 dot = 20 households"]);
  assert.equal(rows[2].note, true);
  assert.equal(legendSubRows(l.style, fc, fields, 14.2).at(-1).label, "1 dot = 5 households", "zoomed in: fewer per dot");
  // The picture: only the dots shown at its zoom, small and unoutlined.
  const svg = (zoom) => buildSVG({ title: "t", bounds: [-0.01, -0.01, 0.01, 0.01], width: 400, height: 400, legend: false, zoom, layers: [{ id: "L1", label: "x", style: l.style, geojson: fc, fields }] });
  const circles = (zoom) => (svg(zoom).match(/<circle[^>]*r="1\.6"/g) || []).length;
  assert.equal(circles(12), 2);
  assert.equal(circles(15), 3);
  assert.equal(subRowKind("point"), "point", "the groups' swatches are dots, not lines");
  assert.doesNotMatch(swatchSVG("point", { ...l.style, color: "#2563eb" }), /stroke/);
  assert.deepEqual(swatchColors(l.style, fc, fields), ["#2563eb", "#f97316"]);
  assert.equal(perDotText(DOT_SETS.age, 1), "1 dot = 1 person");
});

test("census dots: a set to choose, renters and owners unless said; the panel says what a dot is and that it isn't a home", () => {
  assert.deepEqual(census.resolveSource({ plugin: "census", level: "dots", year: 2021 }).source.set, "tenure");
  assert.deepEqual(census.resolveSource({ plugin: "census", level: "dots", set: "commute", year: 2021 }).source.set, "commute");
  assert.equal(census.sourceChoices({ source: { level: "dots", set: "tenure" } })[0].choices.length, Object.keys(DOT_SETS).length);
  assert.deepEqual(census.dotsIn("how people get to work as dots"), { source: { plugin: "census", level: "dots", set: "commute", year: 2021 }, what: "how people get to work (dots)", field: "census.dot" });
  const layer = { source: { plugin: "census", level: "dots", set: "tenure", year: 2021 } };
  const dot = (g) => ({ type: "Feature", geometry: null, properties: { "@type": "census", level: "dots", set: "tenure", "_census.dot": g, per: 20, lvs: [100, 50, 20] } });
  const lines = censusSummary([dot("owner"), dot("owner"), dot("owner"), dot("renter")], { layer }).map((x) => x.text);
  assert.equal(lines[0], "owners ≈ 60 · renters ≈ 20 households");
  assert.equal(lines[1], "1 dot = 100 households zoomed out; zoom in for more dots, down to 20 households each.");
  assert.match(lines[2], /at random within each dissemination area's populated blocks, so a dot isn't a home/);
  assert.equal(census.nameOf(dot("renter").properties), "renters");
  assert.match(census.describe(layer.source), /dots of renters and owners, by dissemination area/);
});

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
test("chat: counts as dots add a dots layer; without dots, the figure as before", async () => {
  const spec = emptySpec();
  const out = await interpret({ catalog, spec, text: "renters and owners as dots", fetch: async () => new Response("", { status: 404 }) });
  assert.deepEqual(spec.layers.map((l) => [l.label, l.source]), [["renters and owners (dots)", { plugin: "census", level: "dots", set: "tenure", year: 2021 }]]);
  assert.match(out.changes.notes[0], /dots of renters and owners/);
  const spec2 = emptySpec();
  await interpret({ catalog, spec: spec2, text: "renters", fetch: async () => new Response("", { status: 404 }) });
  assert.notEqual(spec2.layers[0]?.source?.level, "dots");
});

test("chat: another set as dots shows it instead on the dots layer, unless 'also'; areas again leave no dots colouring", async () => {
  const fetch = async () => new Response("", { status: 404 });
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "renters and owners as dots", fetch });
  const out = await interpret({ catalog, spec, text: "now dots of age groups", fetch });
  assert.deepEqual(spec.layers.map((l) => [l.label, l.source.set, l.style.colorBy, l.style.dots]), [["age groups (dots)", "age", "census.dot", true]]);
  assert.match(out.changes.notes[0], /^L\d+: dots of age groups/);
  await interpret({ catalog, spec, text: "also how people get to work as dots", fetch });
  assert.deepEqual(spec.layers.map((l) => l.source.set), ["age", "commute"]);
  // Back to areas: no dots, nor their colouring.
  await interpret({ catalog, spec, text: "renters by census tract", fetch });
  const ct = spec.layers.find((l) => l.source.level === "ct");
  assert.ok(ct, "a tracts layer, one way or another");
  assert.equal(ct.style.dots, false);
  assert.notEqual(ct.style.colorBy, "census.dot");
});

test("a dots layer's panel: how many of each group, quickly; its tens of thousands of dots aren't summed up one by one", async () => {
  const { layerSummary } = await import("../js/map/core/layerbar.js");
  const fields = Object.entries(dotFields("age")).map(([name, f]) => ({ ...f, key: `census.${name}`, prop: `_census.${name}` }));
  const g = ["0_14", "15_34", "35_64", "65plus"];
  // Named, as the app names them (the group: census nameOf), which made each its own item.
  const fc = { type: "FeatureCollection", features: Array.from({ length: 46000 }, (_, i) => ({ type: "Feature", geometry: { type: "Point", coordinates: [i * 1e-5, 0] }, properties: { "@type": "census", name: g[i % 4], "_census.dot": g[i % 4], ...(i % 10 === 0 ? { _outside: true } : {}) } })) };
  const t = performance.now();
  const s = layerSummary(fc, { colorBy: "census.dot", dots: true }, { catalog, fields });
  assert.ok(performance.now() - t < 200, `${Math.round(performance.now() - t)} ms`);
  assert.deepEqual(s.items, []);
  assert.deepEqual(s.categories.map((c) => [c.label, c.n]), [["0–14", 9200], ["15–34", 11500], ["35–64", 9200], ["65 and over", 11500]], "those in the area");
});

test("chat: a figure for a dots layer colours areas by it (the dots' set left behind); its note is readable", async () => {
  const fetch = async () => new Response("", { status: 404 });
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "age groups as dots", fetch });
  const out = await interpret({ catalog, spec, text: "median income", fetch });
  const l = spec.layers[0];
  assert.equal(spec.layers.length, 1);
  assert.equal(l.source.level, "da");
  assert.equal(l.source.set, undefined);
  assert.equal(l.style.dots, false);
  assert.equal(l.style.colorBy, "census.hh_income_median");
  assert.doesNotMatch(out.changes.notes.join(" "), /census plugin|level da/);
  assert.match(out.changes.notes.join(" "), /by dissemination area \(Statistics Canada, 2021 Census\)/);
});

test("chat: dots in a place set the area too ('renters and owners as dots in Victoria')", async () => {
  const places = localPlacesFetch(async (url) => {
    try { return new Response(readFileSync(new URL(`../${url.replace(/^\.?\//, "")}`, import.meta.url))); } catch { return new Response("", { status: 404 }); }
  });
  const spec = emptySpec();
  const out = await interpret({ catalog, spec, text: "renters and owners as dots in Victoria", fetch: places });
  assert.deepEqual(spec.layers.map((l) => l.source?.level), ["dots"]);
  assert.deepEqual(out.reply.area.map((a) => a.split(",")[0]), ["Victoria"]);
  assert.deepEqual(spec.places.map((p) => p.name), ["Victoria"]);
});

test("chat: 'drop dots' removes the one dots layer, though 'dots' is a filler word (a miss, #34)", async () => {
  const fetch = async () => new Response("", { status: 404 });
  for (const say of ["drop dots", "remove dots", "remove the dots layer", "get rid of the dots"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text: "how people get to work as dots", fetch });
    assert.equal(spec.layers.length, 1);
    const out = await interpret({ catalog, spec, text: say, fetch });
    assert.equal(out.by, "parser", say);
    assert.deepEqual(spec.layers, [], say);
  }
  // Two dots layers: which one isn't said, so it's offered, not guessed.
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "how people get to work as dots", fetch });
  await interpret({ catalog, spec, text: "also renters and owners as dots", fetch });
  assert.equal(spec.layers.length, 2);
  const out = await interpret({ catalog, spec, text: "drop dots", fetch });
  assert.equal(out.by, "nobody");
  assert.equal(spec.layers.length, 2);
  assert.deepEqual(out.suggestions.map((s) => s.name), ["how people get to work (dots)", "renters and owners (dots)"]);
});
