// Layers whose features come from a plugin (js/map/plugins/: features), not the GOB.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testSource, VICTORIA } from "./sourceplugin.helper.mjs";
import { fetchLayer, describeQuery } from "../js/map/core/data.js";
import { pluginsFor, sourcePlugin, fieldsFor } from "../js/map/plugins/index.js";
import { pluginLayer, layerKey, describeLayer, setCustomTags, emptySpec, applyActions } from "../js/map/core/spec.js";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const areas = (extra = {}) => pluginLayer({ plugin: "testsource", level: "da", ...extra }, { label: "renters" }, []);

test("a plugin layer's features come from its plugin, then run through it as an OSM layer's would", async () => {
  testSource.calls.length = 0;
  const l = areas();
  const { geojson, fields } = await fetchLayer(l, VICTORIA);
  assert.deepEqual(testSource.calls, [{ bbox: VICTORIA, source: { plugin: "testsource", level: "da" } }]);
  assert.deepEqual(geojson.features.map((f) => f.properties["@id"]), ["A1", "A2"]);
  assert.ok(geojson.features.every((f) => f.properties["_testsource.seen"] === true)); // enrich ran
  assert.deepEqual(fields.map((f) => f.key), ["testsource.renters", "testsource.share"]);
});

test("only its own plugin applies to a plugin layer, and to no OSM layer", () => {
  assert.deepEqual(pluginsFor(areas()).map((p) => p.id), ["testsource"]);
  assert.equal(sourcePlugin(areas()), testSource);
  assert.equal(sourcePlugin({ tags: { amenity: "cafe" } }), null);
  assert.ok(!pluginsFor({ tags: { type: "route", route: "bus" } }).includes(testSource));
  // A plugin without features can't be a source, even named as one.
  assert.equal(sourcePlugin({ tags: {}, source: { plugin: "transit" } }), null);
  assert.deepEqual(fieldsFor(areas(), VICTORIA).map((f) => f.key), ["testsource.renters", "testsource.share"]);
});

test("a source no plugin supplies fails with a clear message", async () => {
  await assert.rejects(fetchLayer({ ...areas(), source: { plugin: "nope" } }, VICTORIA), /no plugin "nope" supplies features/);
});

test("a plugin layer is told apart by its source, not its (empty) tags", () => {
  assert.equal(layerKey(areas()), layerKey(areas()));
  assert.notEqual(layerKey(areas()), layerKey(areas({ level: "ct" })));
  assert.notEqual(layerKey(areas()), layerKey({ tags: {} }));
  assert.equal(layerKey({ tags: { amenity: "cafe" } }), JSON.stringify({ amenity: "cafe" }));
});

test("a plugin layer says where it's from", () => {
  const l = areas({ year: 2021 });
  assert.match(describeLayer(l), /from the testsource plugin \(level da, year 2021\)/);
  assert.equal(describeQuery(l), "from the testsource plugin (level da, year 2021)");
});

test("a plugin layer given tags becomes an OSM layer", () => {
  const l = setCustomTags(areas(), { amenity: "cafe" });
  assert.equal(l.source, undefined);
  assert.equal(sourcePlugin(l), null);
});

test("the chat's edits leave a plugin layer alone, and an OSM layer added beside it is added", () => {
  const spec = emptySpec();
  spec.layers.push(areas());
  const ch = applyActions(catalog, spec, { area: [], actions: [{ op: "add", what: "cafes", osm: "amenity=cafe", color: "" }] }, "add cafes");
  assert.deepEqual(spec.layers.map((l) => (l.source ? "source" : Object.keys(l.tags).join())), ["source", "amenity"]);
  assert.ok(!ch.notes.some((n) => /already shows/.test(n)), ch.notes.join("; "));
});

test("a plugin feature's popup doesn't link to OpenStreetMap", async () => {
  const { summarize } = await import("../js/map/core/featureinfo.js");
  assert.equal(summarize({ "@type": "testsource", "@id": "A1", _area: 1e5 }, { fields: [] }).osm, null);
  assert.deepEqual(summarize({ "@type": "way", "@id": 5 }, { fields: [] }).osm, { type: "way", id: 5 });
});

test("a popup shows the figure its layer is coloured by first, even one the plugin doesn't show in popups", async () => {
  const { summarize } = await import("../js/map/core/featureinfo.js");
  const fields = [
    { key: "t.a", prop: "_t.a", label: "a", popup: "top" },
    { key: "t.b", prop: "_t.b", label: "b", popup: false },
  ];
  const props = { "@type": "testsource", "@id": "A1", "_t.a": "x", "_t.b": "y" };
  assert.deepEqual(summarize(props, { fields }).rows.map((r) => r[0]), ["a"]);
  assert.deepEqual(summarize(props, { fields, colorBy: "t.b" }).rows.map((r) => r[0]), ["b", "a"]);
});

test("plugin hooks for the panel: summary lines over the features drawn, source choices with a choice, a note when empty", async () => {
  const { summaryLines, sourceChoices, emptyNote } = await import("../js/map/plugins/index.js");
  const l = areas();
  testSource.summary = (fs, { colorBy }) => [{ text: `${fs.length} drawn${colorBy ? ` by ${colorBy.key}` : ""}` }, { text: "" }];
  testSource.sourceChoices = () => [{ key: "level", label: "areas", choices: [{ value: "da", label: "DAs" }, { value: "ct", label: "CTs" }] }, { key: "year", label: "year", choices: [{ value: 2021, label: "2021" }] }];
  testSource.emptyNote = () => "nothing here";
  try {
    const fc = { features: [{ properties: {} }, { properties: { _outside: true } }, { properties: { _hidden: true } }] };
    assert.deepEqual(summaryLines(l, fc, []), [{ text: "1 drawn" }]);
    assert.deepEqual(summaryLines({ ...l, style: { colorBy: "testsource.share" } }, fc, [{ key: "testsource.share" }]), [{ text: "1 drawn by testsource.share" }]);
    assert.deepEqual(sourceChoices(l).map((c) => c.key), ["level"]); // a single choice isn't one
    assert.equal(emptyNote(l), "nothing here");
    assert.equal(emptyNote({ tags: { amenity: "cafe" } }), null);
  } finally {
    delete testSource.summary; delete testSource.sourceChoices; delete testSource.emptyNote;
  }
});
