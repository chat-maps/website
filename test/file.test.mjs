// Tests for data files at a URL: CSV, JSON and GeoJSON (js/map/plugins/file, js/map/core/csv.js, js/map/core/table.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import file, { fileSource, titleFromUrl, readFile, loadFile, MAX_BYTES } from "../js/map/plugins/file/index.js";
import { parseCsv, separatorOf } from "../js/map/core/csv.js";
import { placeRows } from "../js/map/core/table.js";
import { sourceIn, enrichLayer, fitFields, summaryLines, colorables, pluginCredits } from "../js/map/plugins/index.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { toDoc, fromDoc } from "../js/map/core/mapdoc.js";
import { summarize } from "../js/map/core/featureinfo.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const place = (table, found = []) => placeRows(table, found, { id: "file", src: "x" });

test("csv: quotes, the separator in quotes, line breaks in quotes, \"\" for a quote, CRLF", () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"two\nlines",\n'), [["a", "b", "c"], ["1", "x, y", 'say "hi"'], ["2", "two\nlines", ""]]);
  assert.deepEqual(parseCsv("a,b\n1,2"), [["a", "b"], ["1", "2"]], "no line break at the end");
});

test("csv: the separator, from the first line: semicolons and tabs too; a byte-order mark dropped", () => {
  assert.equal(separatorOf('mapid;name;"a;b"\n'), ";");
  assert.equal(separatorOf("a\tb\tc"), "\t");
  assert.equal(separatorOf("only"), ",");
  assert.deepEqual(parseCsv('﻿mapid;name\nDFPB0004;"Almond Park; south"'), [["mapid", "name"], ["DFPB0004", "Almond Park; south"]]);
});

test("file: a link in a message is a file; not a Google Sheet's, a map's or a share link", () => {
  assert.deepEqual(fileSource("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson"), { plugin: "file", url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson" });
  assert.deepEqual(fileSource("map this (https://example.com/data.csv)."), { plugin: "file", url: "https://example.com/data.csv" }, "without the punctuation after it");
  assert.equal(fileSource("parks in Guelph"), null);
  assert.equal(fileSource("https://www.openstreetmap.org/way/123"), null);
  assert.equal(fileSource("https://www.furfle.com/map#map=abc"), null);
  // A sheet's link goes to the sheet plugin, which comes first.
  assert.equal(sourceIn("https://docs.google.com/spreadsheets/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/edit").plugin, "sheet");
  assert.equal(fileSource("https://docs.google.com/spreadsheets/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/edit"), null);
  assert.equal(sourceIn("https://example.com/data.csv").plugin, "file");
});

test("file: its title from its URL: the file's name, or its dataset's", () => {
  assert.equal(titleFromUrl("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson"), "all week");
  assert.equal(titleFromUrl("https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/public-art/exports/json"), "public art");
  assert.equal(titleFromUrl("https://example.com/"), "Data file");
});

test("file: GeoJSON: each feature a row, placed where its geometry is, lines and all; its own title", () => {
  const r = readFile(JSON.stringify({ type: "FeatureCollection", metadata: { title: "USGS All Earthquakes, Past Week" }, features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [-122.8, 38.8] }, properties: { mag: 1.05, place: "6 km NW of The Geysers, CA", type: "earthquake", url: "https://earthquake.usgs.gov/x" } },
    { type: "Feature", geometry: { type: "Point", coordinates: [-155.5, 19.2] }, properties: { mag: 2.5, place: "Volcano, Hawaii", type: "earthquake" } },
    { type: "Feature", geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] }, properties: { mag: 3, place: "a fault", type: "quarry blast" } },
    { type: "Feature", geometry: { type: "Point", coordinates: [1, 2] }, properties: null },
  ] }));
  assert.equal(r.kind, "geojson");
  assert.equal(r.title, "USGS All Earthquakes, Past Week");
  const { features, missed } = place(r.table);
  assert.equal(missed.length, 0);
  assert.deepEqual(features.map((f) => f.geometry.type), ["Point", "Point", "LineString", "Point"]);
  assert.equal(features[0].properties.name, "6 km NW of The Geysers, CA", "named by its place");
  assert.equal(r.table.address, -1, "every row has a geometry: no address column (\"6 km NW of…\" is none)");
  assert.ok(r.table.columns.some((c) => c.header === "place"), "so the place stays a column");
  assert.equal(r.table.columns.find((c) => c.header === "mag").kind, "number");
});

test("file: a JSON array of objects: nested fields flattened, coordinates found in them; addresses where there are none", () => {
  const r = readFile(JSON.stringify([
    { title_of_work: "Elle Matador", type: "Mural", siteaddress: "1014 Main Street", geo_point_2d: { lon: -123.0995, lat: 49.2755 }, geom: { type: "Feature", geometry: { type: "Point", coordinates: [-123.0995, 49.2755] }, properties: {} } },
    { title_of_work: "Untitled", type: "Sculpture", siteaddress: "675 Elm Street", geo_point_2d: null, geom: null },
    { title_of_work: "Gone", type: "Mural", siteaddress: null, geo_point_2d: null, geom: null },
    { title_of_work: "Spiral", type: "Sculpture", siteaddress: "", geo_point_2d: { lon: -123.1, lat: 49.28 }, geom: null },
  ]));
  assert.equal(r.kind, "json");
  const t = r.table;
  assert.equal(t.columns.find((c) => c.i === t.address), undefined, "the address isn't a field");
  assert.ok(t.address >= 0, "siteaddress is the address column");
  assert.ok(t.lat >= 0 && t.lng >= 0, "geo_point_2d.lat and .lon are the coordinates");
  assert.ok(!t.columns.some((c) => /geom|geo_point/.test(c.header)), "nor are the coordinates");
  const { features, missed } = place(t, [{ type: "Feature", geometry: { type: "Point", coordinates: [-123.36, 48.42] }, properties: { "addr:housenumber": "675", "addr:street": "Elm Street" } }]);
  assert.deepEqual(features.map((f) => [f.properties.name, f.geometry.coordinates]), [["Elle Matador", [-123.0995, 49.2755]], ["Untitled", [-123.36, 48.42]], ["Spiral", [-123.1, 49.28]]]);
  assert.deepEqual(missed, [{ row: 3, address: "", why: "no address" }], "rows numbered from 1, as the file's items");
});

test("file: JSON as an object holding the list", () => {
  const r = readFile(JSON.stringify({ count: 2, results: [{ name: "a", lat: 1, lon: 2 }, { name: "b", lat: 3, lon: 4 }] }));
  assert.deepEqual(place(r.table).features.map((f) => f.geometry.coordinates), [[2, 1], [4, 3]]);
  assert.throws(() => readFile('{"a": 1}'), /no list of rows/);
  assert.throws(() => readFile("[1, 2"), /couldn't be read as JSON/);
});

test("file: CSV with coordinates in a GeoJSON column, or as \"lat, lon\" text; numbers, not codes", () => {
  const csv = '﻿mapid;name;location;in_operation;geom;geo_point_2d\n'
    + 'DFPB0004;"Fountain location: Almond Park";S-side of playground;spring to fall;"{""coordinates"": [-123.1847, 49.2611], ""type"": ""Point""}";49.2611, -123.1847\n'
    + 'DFPB0005;Balaclava Park;NE corner;year round;;49.25, -123.17\n'
    + 'DFPB0006;Clark Park;by the field;year round;;\n';
  const r = readFile(csv);
  assert.equal(r.kind, "csv");
  const { features, missed } = place(r.table);
  assert.deepEqual(features.map((f) => f.geometry.coordinates), [[-123.1847, 49.2611], [-123.17, 49.25]]);
  assert.equal(missed.length, 1);
  assert.equal(features[0].properties.name, "Fountain location: Almond Park");
  assert.ok(r.table.columns.some((c) => c.header === "location"), "a column called location, when rows have coordinates, stays a column");
  const codes = readFile("code,n,lat,lon\n007,12,1,2\n01234,3.5,1,2\n").table;
  const [a, b] = place(codes).features.map((f) => f.properties);
  assert.deepEqual([a["_file.c0"], a["_file.c1"], b["_file.c0"], b["_file.c1"]], ["007", 12, "01234", 3.5]);
});

test("file: Latitude and Longitude columns named otherwise: latitude_deg", () => {
  const r = readFile("ident,name,latitude_deg,longitude_deg\n00A,Total RF Heliport,40.070985,-74.933689\n");
  assert.deepEqual(place(r.table).features[0].geometry.coordinates, [-74.933689, 40.070985]);
});

// A fetch that serves `body` at any URL (and counts the calls).
const serve = (body, { status = 200, headers = {} } = {}, calls = []) => async (url, o) => {
  calls.push(url);
  return new Response(body, { status, headers });
};

test("file: pasting its link adds a layer named after it; it saves and comes back", async () => {
  const spec = emptySpec();
  const url = "https://example.com/data/fountains.csv";
  const { changes, by } = await interpret({ catalog, spec, text: `can you map ${url}`, fetch: serve("name,lat,lon\nAlmond Park,49.26,-123.18\n") });
  assert.equal(by, "parser");
  assert.equal(spec.layers.length, 1);
  assert.deepEqual(spec.layers[0].source, { plugin: "file", url });
  assert.equal(spec.layers[0].label, "fountains");
  assert.ok(changes.notes.some((n) => /from a file at example\.com/.test(n)), changes.notes.join("; "));
  assert.deepEqual(fromDoc(JSON.parse(JSON.stringify(toDoc(spec)))).layers[0].source, spec.layers[0].source);
});

test("file: one that can't be opened, or isn't a data file, says why and adds nothing", async () => {
  const cases = [
    [async () => { throw new TypeError("Failed to fetch"); }, /may not let other sites read it/],
    [serve("nope", { status: 404 }), /no file at that link/],
    [serve("<!DOCTYPE html><html></html>"), /web page/],
    [serve("x", { headers: { "content-length": String(MAX_BYTES + 1) } }), /too big/],
  ];
  for (const [i, [fetch, said]] of cases.entries()) {
    const spec = emptySpec();
    const { changes } = await interpret({ catalog, spec, text: `https://example.com/bad${i}.csv`, fetch });
    assert.equal(spec.layers.length, 0);
    assert.ok(changes.notes.some((n) => said.test(n)), changes.notes.join("; "));
  }
});

test("file: the layer's features, fields, popup, panel lines and credit", async () => {
  const source = { plugin: "file", url: "https://example.com/art.json" };
  const calls = [];
  const rows = [
    { title_of_work: "Elle Matador", type: "Mural", status: "In place", url: "https://example.com/694", geo_point_2d: { lon: -123.0995, lat: 49.2755 } },
    { title_of_work: "Untitled", type: "Sculpture", status: "In place", siteaddress: "675 Elm Street" },
    { title_of_work: "Spiral", type: "Sculpture", status: "Removed", siteaddress: "9 Nowhere St" },
    { title_of_work: "Arch", type: "Mural", status: "In place", geo_point_2d: { lon: -123.1, lat: 49.28 } },
  ];
  await loadFile(source, { fetch: serve(JSON.stringify(rows), {}, calls) });
  const layer = { id: "L1", source, style: {}, tags: {} };
  const asked = [];
  const features = await file.features({ bbox: [-124, 48, -123, 50], layer, addresses: async (b, numbers) => (asked.push(numbers), [{ type: "Feature", geometry: { type: "Point", coordinates: [-123.36, 48.42] }, properties: { "addr:housenumber": "675", "addr:street": "Elm Street" } }]) });
  assert.deepEqual(asked, [["675", "9"]], "only rows without coordinates are looked up");
  assert.equal(calls.length, 1, "read once while fresh");
  const r = await enrichLayer(features, layer, { bbox: [-124, 48, -123, 50] });
  const fields = fitFields(r.fields, r.features);
  assert.ok(colorables(layer).some((f) => f.colorBy === "type"), "a category to colour by");
  const s = summarize(r.features[0].properties, { catalog, fields });
  assert.equal(s.title, "Elle Matador");
  const lines = summaryLines(layer, { features: r.features }, fields);
  assert.deepEqual(lines.map((x) => x.text), ["3 of 4 rows on the map", "Not placed (1): 9 Nowhere St"]);
  const credits = pluginCredits([{ style: { visible: true }, geojson: { features: r.features }, source }]);
  assert.deepEqual(credits.flatMap((g) => g.names.map((n) => n.name)), ["art (example.com)"]);
});
