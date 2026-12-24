// Tests for js/map/plugins/sheet: a Google Sheet's rows as a layer. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sheet, { sheetSource, titleFrom, readTable, placeRows, sheetFields, loadSheet } from "../js/map/plugins/sheet/index.js";
import { readXlsx } from "../js/map/core/xlsx.js";
import { listingAddress } from "../js/map/core/pins.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { toDoc, fromDoc } from "../js/map/core/mapdoc.js";
import { enrichLayer, fitFields, summaryLines, colorables, pluginCredits } from "../js/map/plugins/index.js";
import { summarize } from "../js/map/core/featureinfo.js";
import { makeXlsx } from "./xlsx.helper.mjs";

// A made-up shortlist, laid out like a real one: a title row, then the header.
const ROWS = [
  ["House hunt", null],
  ["City", "Address", "Listing", "Listed", "Price", "Beds", "Over assessed", "Type", "Year built", "Notes"],
  ["Victoria", "#15 675 Elm St", { s: "link", link: "https://listings.example.com/675-elm" }, { n: 46057, style: "date" }, { n: 950000, style: "money" }, 3, { n: 0.0194, style: "percent" }, "Townhouse", 2009, "Good light"],
  ["Victoria", "PH1 12 Oak Ave", null, { n: 46060, style: "date" }, { n: 1200000, style: "money" }, 4, { n: -0.05, style: "percent" }, "house", 1911, null],
  ["Saanich", "B 40 Pine Rd", null, null, { n: 875000, style: "money" }, 2, { n: 0.1, style: "percent" }, "House", 1950, "Kinda remote"],
  ["Victoria", "9 Nowhere St", null, null, { n: 700000, style: "money" }, 2, null, "condo", 1990, null],
  ["Victoria", "10 King St", null, null, { n: 800000, style: "money" }, 3, null, "Condo", 1985, null],
  ["Seen: 3", "", null, null, null, null, null, null, null, null],
];
const tableOf = async (rows = ROWS) => readTable((await readXlsx(await makeXlsx([{ name: "Listings", rows }]))).sheets[0].rows);

// OpenStreetMap addresses in the area, as ctx.addresses gives them.
const osm = (n, street, lng, lat, city) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: { "addr:housenumber": n, "addr:street": street, ...(city ? { "addr:city": city } : {}) } });
const FOUND = [osm("675", "Elm Street", -123.36, 48.42), osm("12", "Oak Avenue", -123.35, 48.43), osm("40", "Pine Road", -123.34, 48.44),
  osm("10", "King Street East", -123.3, 48.4), osm("10", "King Street West", -123.31, 48.4)];

test("sheet: a link to a Google Sheet is a source, with its tab", () => {
  assert.deepEqual(sheetSource("https://docs.google.com/spreadsheets/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/edit?usp=drivesdk"), { plugin: "sheet", id: "1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA" });
  assert.deepEqual(sheetSource("our list: https://docs.google.com/spreadsheets/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/edit#gid=1234567 thanks"), { plugin: "sheet", id: "1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA", gid: "1234567" });
  assert.deepEqual(sheetSource("https://docs.google.com/spreadsheets/u/0/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/htmlview"), { plugin: "sheet", id: "1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA" });
  assert.equal(sheetSource("https://docs.google.com/document/d/1zm_eYBHmDFWm0H4QWWXlmsbYzzI0Nhr43zFeA/edit"), null);
  assert.equal(sheetSource("show cafes"), null);
});

test("sheet: its title from the download's name", () => {
  assert.equal(titleFrom(`attachment; filename="Victoriahouses-Listings.xlsx"; filename*=UTF-8''Victoria%20houses%20-%20Listings.xlsx`), "Victoria houses - Listings");
  assert.equal(titleFrom('attachment; filename="Shortlist.xlsx"'), "Shortlist");
  assert.equal(titleFrom(null), null);
});

test("sheet: an address as a list writes it, without the unit", () => {
  const a = (s) => { const x = listingAddress(s); return x && `${x.number} ${x.street}`; };
  assert.equal(a("35 Dekay St"), "35 Dekay St");
  assert.equal(a("#15 675 Superior St"), "675 Superior St");
  assert.equal(a("106 770 Central Spur Rd"), "770 Central Spur Rd");
  assert.equal(a("PH1 103 Gorge Rd E"), "103 Gorge Rd E");
  assert.equal(a("B 2235 Shelbourne"), "2235 Shelbourne");
  assert.equal(a("4-1105 Esquimalt Rd"), "1105 Esquimalt Rd");
  assert.equal(a("515/517 Wilson St"), "515 Wilson St");
  assert.equal(a("1 532 1/2 Fisgard St"), "532 Fisgard St");
  assert.equal(a("12B Elm St, Victoria BC"), "12b Elm St");
  assert.equal(a("Unit 4, 1105 Esquimalt Rd"), "1105 Esquimalt Rd");
  assert.equal(a("3143 5th Ave"), "3143 5th Ave");
  assert.equal(a("Seen ext. OH"), null);
  assert.equal(a("35\n18"), null);
});

test("sheet: the table's header, address column and what each column holds", async () => {
  const t = await tableOf();
  assert.equal(t.records.length, 5, "the rows after the header with anything in them, but not the tally below the list");
  assert.equal(t.skipped, 1);
  assert.equal(t.records[0].row, 3, "the sheet's own row number");
  assert.equal(t.address, 1);
  const kind = Object.fromEntries(t.columns.map((c) => [c.header, c.kind + (c.format ? `/${c.format}` : "")]));
  assert.deepEqual(kind, { City: "category", Listing: "text", Listed: "text", Price: "number/money", Beds: "number/number", "Over assessed": "number/percent", Type: "category", "Year built": "number/number", Notes: "text" });
  const type = t.columns.find((c) => c.header === "Type");
  assert.deepEqual(type.classes.map((c) => [c.value, c.label]), [["house", "house"], ["condo", "condo"], ["townhouse", "Townhouse"]], "a category's values without case, commonest first");
});

test("sheet: with no Address header, the column of addresses", async () => {
  const t = await tableOf([["Where", "Price"], ["675 Elm St", 1], ["12 Oak Ave", 2], ["40 Pine Rd", 3]]);
  assert.equal(t.address, 0);
});

test("sheet: rows placed by address; those not found, matching two places or not addresses are listed", async () => {
  const { features, missed } = placeRows(await tableOf(), FOUND, "id:");
  assert.deepEqual(features.map((f) => [f.properties.name, f.geometry.coordinates]), [["#15 675 Elm St", [-123.36, 48.42]], ["PH1 12 Oak Ave", [-123.35, 48.43]], ["B 40 Pine Rd", [-123.34, 48.44]]]);
  assert.deepEqual(missed.map((m) => [m.row, m.why.replace(/:.*/, "")]), [[6, "not found in the map's area"], [7, "2 places match"]]);
  const p = features[0].properties;
  assert.equal(p["@type"], "sheet");
  assert.equal(p["@id"], "r3");
  assert.equal(p["_sheet.c4"], 950000);
  assert.equal(p["_sheet.c7"], "townhouse");
  assert.equal(p["_sheet.l2"], "https://listings.example.com/675-elm");
});

test("sheet: rows above and below the list without an address aren't the list; those in it are misses", async () => {
  const t = await tableOf([
    ["Address", "Seen", "Ratio"],
    ["35\n18", "Seen ext.", ""], // tallies under the header
    ["675 Elm St", 1, 0.5],
    ["", "yes", 0.2], // in the list: a miss
    ["12 Oak Ave", 0, 0.1],
    ["", "", "#DIV/0!"], // a formula copied down past the list
    ["Total", 2, ""],
  ]);
  assert.deepEqual(t.records.map((x) => x.row), [3, 4, 5]);
  assert.equal(t.skipped, 2, "the tallies and the total; the error-only row isn't a row at all");
  assert.deepEqual(placeRows(t, FOUND).missed.map((m) => [m.row, m.why]), [[4, "no address"]]);
  // With no address anywhere, nothing is left out.
  const none = await tableOf([["Name", "Notes"], ["A", "x"], ["B", "y"]]);
  assert.equal(none.records.length, 2);
  assert.equal(none.skipped, 0);
});

test("sheet: a unit's letter may be the house number's (B 1143 = 1143B), and back", async () => {
  const t = await tableOf([["Address", "Price"], ["B 1143 Greenwood Ave", 1], ["1150B Greenwood Ave", 2], ["#2 1160 Greenwood Ave", 3], ["C 1170 Greenwood Ave", 4]]);
  const found = [osm("1143B", "Greenwood Avenue", -123.31, 48.41), osm("1143", "Greenwood Avenue", -123.32, 48.42), osm("1150", "Greenwood Avenue", -123.33, 48.43), osm("1160B", "Greenwood Avenue", -123.34, 48.44), osm("1170", "Greenwood Avenue", -123.35, 48.45)];
  const { features, missed } = placeRows(t, found);
  assert.deepEqual(features.map((f) => [f.properties.name, f.geometry.coordinates]), [
    ["B 1143 Greenwood Ave", [-123.31, 48.41]], // 1143B, before plain 1143
    ["1150B Greenwood Ave", [-123.33, 48.43]], // OSM has only 1150
    ["C 1170 Greenwood Ave", [-123.35, 48.45]], // no 1170C: 1170
  ]);
  assert.deepEqual(missed.map((m) => m.row), [4], "unit #2 isn't a letter: 1160B isn't it");
});

test("sheet: rows with lat and lng columns are placed there", async () => {
  const t = await tableOf([["Name", "Lat", "Lng"], ["A", 48.4, -123.3], ["B", 48.5, -123.4]]);
  const { features, missed } = placeRows(t, []);
  assert.deepEqual(features.map((f) => f.geometry.coordinates), [[-123.3, 48.4], [-123.4, 48.5]]);
  assert.equal(missed.length, 0);
});

test("sheet: coordinates where a row has them, its address where it doesn't", async () => {
  const t = await tableOf([["Address", "Latitude", "Longitude"], ["1 Nowhere St", 48.4, -123.3], ["675 Elm St", "", ""], ["2 Nowhere St", "48.5", "-123.4"], ["3 Nowhere St", 148, -123]]);
  const { features, missed } = placeRows(t, FOUND);
  assert.deepEqual(features.map((f) => [f.properties.name, f.geometry.coordinates]), [["1 Nowhere St", [-123.3, 48.4]], ["675 Elm St", [-123.36, 48.42]], ["2 Nowhere St", [-123.4, 48.5]]]);
  assert.deepEqual(missed.map((m) => m.address), ["3 Nowhere St"], "a latitude past 90 isn't one: looked up by address");
});

test("sheet: its columns as fields: numbers to colour by, categories, and the rest in popups with links", async () => {
  const fields = sheetFields(await tableOf());
  const by = (h) => Object.values(fields).find((f) => f.label === h);
  assert.equal(by("Price").type, "number");
  assert.equal(by("Price").format(950000), "$950k");
  assert.equal(by("Price").format(1200000), "$1.2M");
  assert.equal(by("Price").format(999990), "$1M", "rounded before the unit is picked");
  assert.equal(by("Over assessed").format(1.94), "1.9%", "a percentage as 0–100, as the census plugin's");
  assert.equal(by("Over assessed").unit, "%");
  assert.equal(by("Year built").format(2009), "2009", "a year, not 2,010");
  assert.equal(by("Beds").colorBy, "Beds");
  assert.deepEqual(by("Type").classes.map((c) => c.label), ["house", "condo", "Townhouse", "blank"]);
  assert.equal(by("Type").missing, "none");
  assert.equal(by("Listing").format("link", { "_sheet.l2": "https://listings.example.com/675-elm" }), '<a href="https://listings.example.com/675-elm" target="_blank" rel="noopener">listings.example.com ↗</a>');
  assert.equal(by("Notes").format("<b>", {}), "&lt;b&gt;");
  assert.equal(by("Notes").colorBy, undefined, "text isn't for colouring");
});

// A Google Sheets export, as fetch gets it.
const SHEET = "https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz/edit#gid=7";
const sheetFetch = (calls = []) => async (url) => {
  calls.push(String(url));
  if (/\/export\?format=xlsx&gid=7$/.test(url)) return new Response(await makeXlsx([{ name: "Listings", rows: ROWS }]), { headers: { "content-disposition": `attachment; filename*=UTF-8''House%20hunt%20-%20Listings.xlsx` } });
  return new Response("", { status: 404 });
};
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("sheet: pasting its link adds a layer named after it; it saves and comes back", async () => {
  const spec = emptySpec();
  const { changes, by } = await interpret({ catalog, spec, text: SHEET, fetch: sheetFetch() });
  assert.equal(by, "parser");
  assert.equal(spec.layers.length, 1);
  const l = spec.layers[0];
  assert.deepEqual(l.source, { plugin: "sheet", id: "1abcdefghijklmnopqrstuvwxyz", gid: "7" });
  assert.equal(l.label, "House hunt - Listings");
  assert.ok(changes.notes.includes('added L1: "House hunt - Listings" → House hunt - Listings (from a Google Sheet (tab 7))'), changes.notes.join("; "));
  assert.deepEqual(fromDoc(JSON.parse(JSON.stringify(toDoc(spec)))).layers[0].source, l.source);
  // Again: already there.
  const again = await interpret({ catalog, spec, text: SHEET, fetch: sheetFetch() });
  assert.equal(spec.layers.length, 1);
  assert.ok(again.changes.notes.some((n) => /already shows/.test(n)), again.changes.notes.join("; "));
});

test("sheet: one that can't be opened says so, and adds nothing", async () => {
  const spec = emptySpec();
  const { changes } = await interpret({ catalog, spec, text: "https://docs.google.com/spreadsheets/d/1zzzzzzzzzzzzzzzzzzzzzzzzz/edit", fetch: async () => { throw new TypeError("Failed to fetch"); } });
  assert.equal(spec.layers.length, 0);
  assert.ok(changes.notes.some((n) => /shared so anyone with the link can view/.test(n)), changes.notes.join("; "));
});

test("sheet: the layer's features, fields, popup, panel lines and credit", async () => {
  const source = sheetSource(SHEET);
  const calls = [];
  await loadSheet(source, { fetch: sheetFetch(calls) });
  const layer = { id: "L1", source, style: {}, tags: {} };
  const asked = [];
  const features = await sheet.features({ bbox: [-124, 48, -123, 49], layer, addresses: async (b, numbers) => (asked.push(numbers), FOUND) });
  assert.deepEqual(asked, [["675", "12", "40b", "40", "9", "10"]], "one query for every row's house number");
  assert.ok(calls.length <= 1, "read once while fresh");
  const r = await enrichLayer(features, layer, { bbox: [-124, 48, -123, 49] });
  const fields = fitFields(r.fields, r.features);
  assert.ok(colorables(layer).some((f) => f.colorBy === "Price"));
  const price = fields.find((f) => f.label === "Price");
  assert.equal(price.key, "sheet.c4");
  const s = summarize(r.features[0].properties, { catalog, fields });
  assert.equal(s.title, "#15 675 Elm St");
  assert.deepEqual(s.rows.map(([k]) => k), ["City", "Listing", "Listed", "Price", "Beds", "Over assessed", "Type", "Year built", "Notes"]);
  const lines = summaryLines(layer, { features: r.features }, fields).map((x) => x.text);
  assert.deepEqual(lines, ["3 of 5 rows on the map", "Not placed (2): 9 Nowhere St, 10 King St"]);
  // Each row not placed, listed in full with why (the line opens to show them).
  const missed = summaryLines(layer, { features: r.features }, fields)[1].items.map((x) => x.text);
  assert.equal(missed.length, 2);
  assert.ok(missed.every((t) => /^row \d+.*: .+/.test(t)), missed.join(" | "));
  assert.equal(summaryLines(layer, { features: r.features }, fields)[1].help, "unmapped-rows", "links to its help page entry");
  // Found in the area's box but outside its outline: said, not drawn.
  r.features[2].properties._outside = true;
  assert.equal(summaryLines(layer, { features: r.features }, fields)[0].text, "2 of 5 rows on the map · 1 just outside the area");
  // Left out by the layer's filters (js/map/core/where.js): said as that, not as outside.
  assert.equal(summaryLines(layer, { features: r.features.filter((f) => !f.properties._outside), _filtered: 1 }, fields)[0].text, "2 of 5 rows on the map · 1 filtered out");
  const credits = pluginCredits([{ style: { visible: true }, geojson: { features: r.features }, source }]);
  assert.deepEqual(credits.flatMap((g) => g.names.map((n) => n.name)), ["House hunt - Listings (Google Sheets)"]);
});
