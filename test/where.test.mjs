// Tests for js/map/core/where.js: filters on a layer's fields. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isFilter, filterTest, opsFor, describeFilter, addFilter } from "../js/map/core/where.js";
import { withoutExcluded, emptySpec, pluginLayer } from "../js/map/core/spec.js";
import { toDoc, fromDoc } from "../js/map/core/mapdoc.js";

const money = (v) => `$${v / 1000}k`;
const FIELDS = [
  { key: "sheet.c5", prop: "_sheet.c5", label: "Date sold" },
  { key: "sheet.c7", prop: "_sheet.c7", label: "Price", type: "number", format: money },
  { key: "sheet.c16", prop: "_sheet.c16", label: "Beds", type: "number" },
  { key: "sheet.c12", prop: "_sheet.c12", label: "scenario", classes: [{ value: "us", label: "us" }, { value: "either", label: "either" }, { value: "none", label: "blank" }], missing: "none" },
  { key: "census.csd", label: "municipality", value: (p) => p.csd },
];
const row = (sold, price, beds, scenario) => ({ "_sheet.c5": sold, "_sheet.c7": price, "_sheet.c16": beds, "_sheet.c12": scenario });
const ROWS = [row(undefined, 950000, 3, "us"), row("2026-03-16", 1050000, 3, "us"), row(undefined, 1200000, 4, "either"), row(undefined, 800000, 2, undefined), row("", undefined, 3, "us")];
const pick = (where) => { const t = filterTest(where, FIELDS); return ROWS.map((r, i) => (t(r) ? i : null)).filter((i) => i !== null); };

test("where: blank and has a value", () => {
  assert.deepEqual(pick([{ field: "sheet.c5", op: "blank" }]), [0, 2, 3, 4], "not sold yet: no Date sold (an empty cell counts as none)");
  assert.deepEqual(pick([{ field: "sheet.c5", op: "set" }]), [1]);
});

test("where: numbers at least and at most; no number doesn't pass", () => {
  assert.deepEqual(pick([{ field: "sheet.c16", op: ">=", value: 3 }]), [0, 1, 2, 4]);
  assert.deepEqual(pick([{ field: "sheet.c7", op: "<=", value: 1000000 }]), [0, 3]);
});

test("where: a category's values", () => {
  assert.deepEqual(pick([{ field: "sheet.c12", op: "in", value: ["us"] }]), [0, 1, 4]);
  assert.deepEqual(pick([{ field: "sheet.c12", op: "in", value: ["us", "either"] }]), [0, 1, 2, 4]);
});

test("where: filters together, and a field read by value()", () => {
  assert.deepEqual(pick([{ field: "sheet.c5", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c7", op: "<=", value: 1000000 }]), [0]);
  const t = filterTest([{ field: "census.csd", op: "in", value: ["Victoria"] }], FIELDS);
  assert.equal(t({ csd: "Victoria" }), true);
  assert.equal(t({ csd: "Saanich" }), false);
});

test("where: a field the layer doesn't have yet, or a broken filter, keeps everything", () => {
  assert.equal(filterTest([{ field: "sheet.c99", op: "blank" }], FIELDS), null);
  assert.equal(filterTest([{ field: "sheet.c7", op: ">=" }], FIELDS), null, "no number");
  assert.equal(filterTest([], FIELDS), null);
  assert.equal(isFilter({ field: "sheet.c7", op: "~", value: 1 }), false);
  assert.equal(isFilter({ field: "sheet.c12", op: "in", value: [] }), false);
  assert.equal(isFilter({ field: "sheet.c5", op: "blank" }), true);
});

test("where: what a field can be filtered by, and filters as words", () => {
  assert.deepEqual(opsFor(FIELDS[1]), [">=", "<=", "blank", "set"]);
  assert.deepEqual(opsFor(FIELDS[3]), ["in", "out", "blank", "set"]);
  assert.deepEqual(opsFor(FIELDS[0]), ["blank", "set"]);
  assert.equal(describeFilter({ field: "sheet.c5", op: "blank" }, FIELDS[0]), "Date sold: blank");
  assert.equal(describeFilter({ field: "sheet.c7", op: "<=", value: 1100000 }, FIELDS[1]), "Price ≤ $1100k");
  assert.equal(describeFilter({ field: "sheet.c16", op: ">=", value: 3 }, FIELDS[2]), "Beds ≥ 3");
  assert.equal(describeFilter({ field: "sheet.c12", op: "in", value: ["us", "either"] }, FIELDS[3]), "scenario: us or either");
});

test("where: a new filter replaces its like on the same field", () => {
  let w = addFilter([], { field: "sheet.c5", op: "blank" });
  w = addFilter(w, { field: "sheet.c7", op: "<=", value: 1e6 });
  w = addFilter(w, { field: "sheet.c7", op: ">=", value: 5e5 });
  w = addFilter(w, { field: "sheet.c7", op: "<=", value: 9e5 });
  w = addFilter(w, { field: "sheet.c5", op: "set" });
  assert.deepEqual(w, [{ field: "sheet.c7", op: ">=", value: 5e5 }, { field: "sheet.c7", op: "<=", value: 9e5 }, { field: "sheet.c5", op: "set" }]);
});

test("where: a layer's features without those its filters leave out, counting those in the area", () => {
  const f = (i, props) => ({ type: "Feature", properties: { "@type": "sheet", "@id": `r${i}`, ...props }, geometry: { type: "Point", coordinates: [0, 0] } });
  const fc = { type: "FeatureCollection", features: [f(1, row(undefined)), f(2, row("2026-01-01")), f(3, { ...row("2026-01-02"), _outside: true })] };
  const out = withoutExcluded(fc, [], null, filterTest([{ field: "sheet.c5", op: "blank" }], FIELDS));
  assert.deepEqual(out.features.map((x) => x.properties["@id"]), ["r1"]);
  assert.equal(out._filtered, 1, "the one outside the area isn't counted");
  assert.equal(withoutExcluded(out).features.length, 3, "all of them, to filter again");
});

test("where: saved with the map, broken ones left out", () => {
  const spec = emptySpec();
  const l = pluginLayer({ plugin: "sheet", id: "1abcdefghijklmnopqrstuvwxyz" }, { label: "Houses" });
  l.where = [{ field: "sheet.c5", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c12", op: "in", value: ["us"] }];
  spec.layers.push(l);
  const doc = JSON.parse(JSON.stringify(toDoc(spec)));
  assert.deepEqual(fromDoc(doc).layers[0].where, l.where);
  doc.layers[0].where.push({ field: "sheet.c7", op: "<=", value: "lots" }, "junk");
  assert.deepEqual(fromDoc(doc).layers[0].where, l.where);
  delete l.where;
  assert.equal(toDoc(spec).layers[0].where, undefined);
});

// ---- filters asked for in the chat ----
import { filterRequest } from "../js/map/core/where.js";

const HOUSE = [
  { key: "sheet.c3", label: "Date listed" },
  { key: "sheet.c4", label: "Date sold" },
  { key: "sheet.c6", label: "Price (current or sold)", type: "number", format: money },
  { key: "sheet.c7", label: "Starting price", type: "number", format: money },
  { key: "sheet.c8", label: "Assessed price 2026", type: "number", format: money },
  { key: "sheet.c9", label: "Year built", type: "number" },
  { key: "sheet.c10", label: "List price %age over assessed price", type: "number", unit: "%" },
  { key: "sheet.c11", label: "Building Type", classes: [{ value: "house", label: "House" }, { value: "townhouse", label: "Townhouse" }, { value: "duplex", label: "Duplex" }, { value: "none", label: "blank" }], missing: "none" },
  { key: "sheet.c12", label: "Suite?", classes: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }, { value: "none", label: "blank" }], missing: "none" },
  { key: "sheet.c16", label: "Beds", type: "number" },
  { key: "sheet.c17", label: "Baths", type: "number" },
  { key: "sheet.c20", label: "Garage" },
  { key: "sheet.c25", label: "Notes" },
];
const houses = (where) => ({ layer: { id: "L2", label: "Victoria houses", ...(where ? { where } : {}) }, fields: HOUSE });
const parks = { layer: { id: "L1", label: "parks" }, fields: [] };
const ask = (text, where) => filterRequest(text, [parks, houses(where)]);

test("filterRequest: blank or not, from with/without and hide", () => {
  for (const t of ["only houses without a date sold", "only the ones with no date sold", "hide the ones with a date sold", "just show houses where date sold is blank"])
    assert.deepEqual(ask(t)?.where, [{ field: "sheet.c4", op: "blank" }], t);
  for (const t of ["only houses with a date sold", "hide houses without a date sold"]) assert.deepEqual(ask(t)?.where, [{ field: "sheet.c4", op: "set" }], t);
  assert.equal(ask("only houses with a garage")?.where[0].field, "sheet.c20");
  assert.equal(ask("only houses without a date sold").layer, "L2");
  assert.equal(ask("only houses without a date sold").what, "only Date sold: blank");
});

test("filterRequest: numbers, as typed", () => {
  const one = (t) => ask(t)?.where;
  assert.deepEqual(one("only 3+ beds"), [{ field: "sheet.c16", op: ">=", value: 3 }]);
  assert.deepEqual(one("3 or more beds"), [{ field: "sheet.c16", op: ">=", value: 3 }]);
  assert.deepEqual(one("at least 2 baths"), [{ field: "sheet.c17", op: ">=", value: 2 }]);
  assert.deepEqual(one("more than 3 bedrooms"), undefined, "bedrooms isn't Beds (no guessing at other words)");
  assert.deepEqual(one("more than 3 beds"), [{ field: "sheet.c16", op: ">", value: 3 }]);
  assert.deepEqual(one("only built after 1950"), [{ field: "sheet.c9", op: ">", value: 1950 }]);
  assert.deepEqual(one("built since 1950"), [{ field: "sheet.c9", op: ">=", value: 1950 }]);
  assert.deepEqual(one("year built over 1950"), [{ field: "sheet.c9", op: ">", value: 1950 }]);
  assert.deepEqual(one("only 2 to 4 beds"), [{ field: "sheet.c16", op: ">=", value: 2 }, { field: "sheet.c16", op: "<=", value: 4 }]);
  assert.deepEqual(one("beds between 2 and 4"), [{ field: "sheet.c16", op: ">=", value: 2 }, { field: "sheet.c16", op: "<=", value: 4 }]);
  assert.deepEqual(one("only 3 beds"), [{ field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c16", op: "<=", value: 3 }], "a bare number: exactly");
  assert.deepEqual(one("hide houses under 2 baths"), [{ field: "sheet.c17", op: ">=", value: 2 }], "hide flips the comparison");
  assert.deepEqual(one("starting price under $1.1M"), [{ field: "sheet.c7", op: "<", value: 1100000 }]);
  assert.deepEqual(one("starting price at most 950k"), [{ field: "sheet.c7", op: "<=", value: 950000 }]);
  assert.deepEqual(one("assessed price 2026 under 1,000,000"), [{ field: "sheet.c8", op: "<", value: 1000000 }], "the field's own number isn't the condition");
});

test("filterRequest: words that fit several fields are a choice", () => {
  const r = ask("price under 1.1M");
  assert.deepEqual(r.choices.map((c) => c.label), ["Price (current or sold)", "Starting price", "Assessed price 2026"]);
  assert.deepEqual(r.choices[1].where, [{ field: "sheet.c7", op: "<", value: 1100000 }]);
  // (Not the percentage field: an amount isn't a percentage; and the other way round.)
  assert.deepEqual(ask("only over assessed by more than 5%")?.where, [{ field: "sheet.c10", op: ">", value: 5 }], "a percentage: the percentage field");
  assert.deepEqual(ask("price under 1100000").choices.length, 4, "a plain number could be any of them");
  // With the rest of the message's filters in each choice.
  const r2 = ask("only 3+ beds and price under 1.1M");
  assert.deepEqual(r2.choices[0].where, [{ field: "sheet.c16", op: ">=", value: 3 }, { field: "sheet.c6", op: "<", value: 1100000 }]);
  assert.equal(r2.choices[0].what, "only Beds ≥ 3, Price (current or sold) < $1100k");
});

test("filterRequest: several at once, added to the layer's filters", () => {
  const r = ask("only houses without a date sold and 3+ beds");
  assert.deepEqual(r.where, [{ field: "sheet.c4", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }]);
  const r2 = ask("only 4+ beds", [{ field: "sheet.c4", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }]);
  assert.deepEqual(r2.where, [{ field: "sheet.c4", op: "blank" }, { field: "sheet.c16", op: ">=", value: 4 }], "a new bound replaces the old");
});

test("filterRequest: a category's values", () => {
  assert.deepEqual(ask("only townhouses")?.where, [{ field: "sheet.c11", op: "in", value: ["townhouse"] }], "a value alone, with 'only'");
  assert.deepEqual(ask("only building type house or duplex")?.where, [{ field: "sheet.c11", op: "in", value: ["house", "duplex"] }]);
  assert.deepEqual(ask("hide townhouses")?.where, [{ field: "sheet.c11", op: "in", value: ["house", "duplex", "none"] }]);
  assert.deepEqual(ask("only suite yes")?.where, [{ field: "sheet.c12", op: "in", value: ["yes"] }]);
  assert.equal(ask("only yes"), null, "a vague value needs its field");
  assert.equal(ask("townhouses"), null, "a value alone, without 'only', isn't a filter");
});

test("filterRequest: filters off", () => {
  const on = [{ field: "sheet.c4", op: "blank" }, { field: "sheet.c16", op: ">=", value: 3 }];
  for (const t of ["show all again", "clear the filters", "remove filters", "show all houses again", "unfilter", "show everything"])
    assert.deepEqual(ask(t, on)?.where, [], t);
  assert.deepEqual(ask("remove the beds filter", on)?.where, [{ field: "sheet.c4", op: "blank" }]);
  assert.equal(ask("remove the beds filter", on).what, "no filter on Beds");
  assert.equal(ask("show all again"), null, "nothing filtered: not a filter request");
});

test("filterRequest: not other messages", () => {
  for (const t of ["show parks", "make the houses red", "remove the parks", "only parks", "hide the houses", "colour the houses by price", "add schools and cafes", "pin 35 dekay st"])
    assert.equal(ask(t), null, t);
  assert.equal(filterRequest("only 3+ beds", [parks]), null, "no layer with fields");
});

// ---- colour by a field, asked for in the chat ----
import { colorRequest } from "../js/map/core/where.js";

test("colorRequest: a field to colour by, named after 'by'; several that fit are a choice; only fields that colour", () => {
  const COLOURS = HOUSE.map((f) => (f.type === "number" || f.classes ? { ...f, colorBy: f.label } : f));
  const layers = [parks, { layer: { id: "L2", label: "Victoria houses" }, fields: COLOURS }];
  assert.deepEqual(colorRequest("color houses by beds", layers), { layer: "L2", field: "sheet.c16", what: "Beds" });
  assert.deepEqual(colorRequest("shade them by starting price", layers), { layer: "L2", field: "sheet.c7", what: "Starting price" });
  assert.deepEqual(colorRequest("colour by building type", layers).field, "sheet.c11");
  const r = colorRequest("color houses by price", layers);
  assert.deepEqual(r.choices.map((c) => c.label), ["Price (current or sold)", "Starting price", "Assessed price 2026", "List price %age over assessed price"]);
  assert.deepEqual(r.choices[1], { layer: "L2", colorBy: "sheet.c7", what: "coloured by Starting price", label: "Starting price" });
  assert.equal(colorRequest("colour by notes", layers), null, "a field that doesn't colour");
  assert.equal(colorRequest("show houses by the sea", layers), null, "no colour asked for");
  assert.equal(colorRequest("color houses by price", [parks]), null);
});

// ---- hiding a value of a field whose classes come from the data ----
import { fieldsFor, fitFields } from "../js/map/plugins/index.js";

test("filterRequest: 'drop amtrak' hides one operator of transit routes, and it stays hidden", () => {
  const layer = { id: "L1", label: "transit", tags: { type: "route", route: ["bus", "train"] }, types: "rel" };
  const op = fieldsFor(layer, null).find((f) => f.key === "transit.operator");
  assert.ok(op, "transit routes have an operator field");
  const route = (name, operator) => ({ type: "Feature", geometry: null, properties: { name, ...(operator ? { operator, [op.prop]: operator } : {}) } });
  const all = [route("1", "TARTA"), route("2", "TARTA"), route("Lake Shore Limited", "Amtrak"), route("Capitol Limited", "Amtrak"), route("Shuttle", null)];
  const fields = fitFields(fieldsFor(layer, null), all);
  const r = filterRequest("drop amtrak", [{ layer, fields }]);
  assert.deepEqual(r.where, [{ field: "transit.operator", op: "out", value: ["Amtrak"] }]);
  assert.equal(r.what, "only operator: not Amtrak");
  const shown = (fs) => all.filter((f) => filterTest(r.where, fs)(f.properties)).map((f) => f.properties.name);
  assert.deepEqual(shown(fields), ["1", "2", "Shuttle"]);
  // The classes fitted again to what's left (no Amtrak class now): still hidden.
  assert.deepEqual(shown(fitFields(fieldsFor(layer, null), all.filter((f) => f.properties[op.prop] !== "Amtrak"))), ["1", "2", "Shuttle"]);
  // A second one hidden adds up.
  assert.deepEqual(addFilter(r.where, { field: "transit.operator", op: "out", value: ["TARTA"] }), [{ field: "transit.operator", op: "out", value: ["Amtrak", "TARTA"] }]);
});

test("filterRequest: 'exclude indian' hides a cuisine of restaurants", () => {
  const layer = { id: "L1", label: "restaurants", tags: { amenity: "restaurant" }, types: "nwr" };
  const cuisine = fieldsFor(layer, null).find((f) => f.label === "cuisine");
  const place = (name, c) => ({ type: "Feature", geometry: null, properties: { name, ...(c ? { cuisine: c, [cuisine.prop]: c } : {}) } });
  const all = [place("Tandoor", "indian"), place("Curry & Pizza", "indian;pizza"), place("Luigi's", "italian"), place("Sakura", "japanese"), place("Diner", null)];
  const fields = fitFields(fieldsFor(layer, null), all);
  for (const text of ["exclude indian", "no indian restaurants please", "hide the indian ones"]) {
    const r = filterRequest(text, [{ layer, fields }]);
    assert.deepEqual(r?.where, [{ field: cuisine.key, op: "out", value: ["indian"] }], text);
    assert.deepEqual(all.filter((f) => filterTest(r.where, fields)(f.properties)).map((f) => f.properties.name), ["Luigi's", "Sakura", "Diner"], text);
  }
  // Only one cuisine: the others hidden, a ;-list kept when one of its values is.
  const only = filterRequest("only italian or pizza", [{ layer, fields }]);
  assert.deepEqual(all.filter((f) => filterTest(only.where, fields)(f.properties)).map((f) => f.properties.name), ["Curry & Pizza", "Luigi's"]);
});

// ---- the editor's filter cards (chat-maps/website#168) ----
import { filterCard, toggleValue, setMatch } from "../js/map/core/where.js";
import { filterChoices } from "../js/map/plugins/index.js";

const HAS = { key: "inside.has", prop: "_inside.has", label: "has", fit: true, multiple: true, missing: "none", none: "nothing mapped inside", classes: [] };
const PARKS = [{ "_inside.has": "dog park;soccer field;playground" }, { "_inside.has": "dog park;playground" }, { "_inside.has": "soccer field" }, {}];
const parksWith = (where) => { const t = filterTest(where, [HAS]); return PARKS.map((r, i) => (t(r) ? i : null)).filter((i) => i !== null); };

test("where: a list's values, any of them or all of them", () => {
  assert.deepEqual(parksWith([{ field: "inside.has", op: "in", value: ["dog park", "soccer field"] }]), [0, 1, 2], "a dog park or a soccer field");
  assert.deepEqual(parksWith([{ field: "inside.has", op: "all", value: ["dog park", "soccer field"] }]), [0], "a dog park and a soccer field");
  assert.ok(isFilter({ field: "inside.has", op: "all", value: ["dog park"] }));
  assert.equal(describeFilter({ field: "inside.has", op: "all", value: ["dog park", "soccer field"] }, HAS), "has: Dog park and Soccer field");
  assert.deepEqual(addFilter([{ field: "inside.has", op: "in", value: ["dog park"] }], { field: "inside.has", op: "all", value: ["pool"] }), [{ field: "inside.has", op: "all", value: ["pool"] }], "one list of values per field");
});

test("where: a category's missing value picks the features without one", () => {
  // (scenario's "blank" is its missing class: the row with no scenario.)
  assert.deepEqual(pick([{ field: "sheet.c12", op: "in", value: ["none"] }]), [3]);
});

test("filter cards: which controls a field gets", () => {
  const OPEN = { key: "open.now", label: "open now", selfNamed: true, classes: [{ value: "open", label: "open now" }, { value: "closed", label: "closed now" }], missing: "none" };
  assert.deepEqual(filterCard(OPEN, 4), { kind: "classes", label: false, match: false, many: false }, "open now's values say it all");
  assert.deepEqual(filterCard(HAS, 6), { kind: "classes", label: true, match: true, many: false }, "a list: any of or all of");
  assert.equal(filterCard(HAS, 30).many, true, "too many values to show them all");
  assert.equal(filterCard(HAS, 10).many, false, "8 values, other and none: all shown");
  assert.equal(filterCard(FIELDS[1]).kind, "number");
  assert.equal(filterCard({ ...FIELDS[1], classes: [{ value: 1, label: "≤ $1M" }] }).kind, "number", "a number field's colour ranges aren't values to pick");
  assert.equal(filterCard(FIELDS[0]).kind, "text");
});

test("filters in words: values that say what they are, without their field's name", () => {
  // (On the legend's "⏷ 10 of 216" and in the layer's editor, #171.)
  const OPEN = { key: "open.now", label: "open now", selfNamed: true, classes: [{ value: "open", label: "open now" }, { value: "closed", label: "closed now" }], missing: "none" };
  assert.equal(describeFilter({ field: "open.now", op: "in", value: ["open"] }, OPEN), "open now");
  assert.equal(describeFilter({ field: "open.now", op: "in", value: ["open", "closed"] }, OPEN), "open now or closed now");
  assert.equal(describeFilter({ field: "open.now", op: "out", value: ["closed"] }, OPEN), "open now: not closed now");
  assert.equal(describeFilter({ field: "inside.has", op: "in", value: ["dog_park"] }, HAS), "has: Dog park", "as its chips say them");
  assert.equal(describeFilter({ field: "inside.has", op: "in", value: ["none"] }, HAS), "has: nothing mapped inside");
});

test("filters: a class that's true or false (a lift at the base or not) is one to pick", () => {
  assert.equal(isFilter({ field: "lifts.base", op: "in", value: [true] }), true);
  assert.equal(isFilter({ field: "lifts.base", op: "in", value: [{}] }), false);
});

test("filter cards: picking and unpicking values, and any of / all of", () => {
  let where = toggleValue(undefined, "inside.has", "dog park");
  assert.deepEqual(where, [{ field: "inside.has", op: "in", value: ["dog park"] }]);
  where = toggleValue(where, "inside.has", "soccer field");
  where = setMatch(where, "inside.has", "all");
  assert.deepEqual(where, [{ field: "inside.has", op: "all", value: ["dog park", "soccer field"] }]);
  where = toggleValue(toggleValue(where, "inside.has", "dog park"), "inside.has", "soccer field");
  assert.deepEqual(where, [], "the last one unpicked: no filter");
  const other = [{ field: "sheet.c16", op: ">=", value: 3 }];
  assert.deepEqual(toggleValue(other, "inside.has", "pool"), [...other, { field: "inside.has", op: "in", value: ["pool"] }], "other filters stay");
});

test("filter choices: every value of a list with how many have it, then the missing one", () => {
  const fs = PARKS.map((properties) => ({ properties }));
  assert.deepEqual(filterChoices(HAS, fs).map((c) => [c.label, c.count]), [["Dog park", 2], ["Playground", 2], ["Soccer field", 2], ["nothing mapped inside", 1]]);
  const scenario = FIELDS[3];
  assert.deepEqual(filterChoices(scenario, ROWS.map((properties) => ({ properties }))).map((c) => [c.label, c.count]), [["us", 3], ["either", 1], ["blank", 1]]);
  assert.deepEqual(filterChoices(FIELDS[1], []), [], "numbers: none");
});

test("a filter asked: the layer named most, and its name isn't a field ('no fill for ski areas')", () => {
  const area = { key: "size.area", label: "area (ha)", type: "number" };
  const layers = [
    { layer: { id: "L8", label: "ski areas" }, fields: [area] },
    { layer: { id: "L10", label: "ski lifts" }, fields: [area, { key: "size.length", label: "length (km)", type: "number" }] },
  ];
  // (Not a filter: the parser's, a fill off.)
  assert.equal(filterRequest("no fill for ski areas", layers, ["L10"]), null);
  assert.equal(filterRequest("no outline for ski areas", layers, ["L10"]), null);
  // The ski areas, though the ski lifts were changed last and share "ski".
  assert.equal(filterRequest("ski areas over 100 ha", layers, ["L10"]).layer, "L8");
  assert.deepEqual(filterRequest("only ski areas with an area", layers, ["L10"]).where, [{ field: "size.area", op: "set" }]);
});

test("a number field's units and other words: \"peaks over 3000 m\", \"higher than\", \"10,000 feet\"", async () => {
  const { fieldsFor } = await import("../js/map/plugins/index.js");
  const layer = { id: "L1", label: "peaks", tags: { natural: "peak" } };
  const fields = fieldsFor(layer);
  const ask = (t) => filterRequest(t, [{ layer, fields }])?.where || null;
  const el = (op, value) => ({ field: "numbers.elevation", op, value });
  assert.deepEqual(ask("peaks over 3000 m"), [el(">", 3000)], "m: metres, not millions");
  assert.deepEqual(ask("peaks over 3000"), [el(">", 3000)], "no field named: its one bare number field (not size's)");
  assert.deepEqual(ask("peaks higher than 3000"), [el(">", 3000)]);
  assert.deepEqual(ask("peaks taller than 9000 ft"), [el(">", 2743.2)]);
  assert.deepEqual(ask("only peaks above 10,000 feet"), [el(">", 3048)]);
  assert.deepEqual(ask("peaks between 2000 and 3000 m"), [el(">=", 2000), el("<=", 3000)]);
  assert.notDeepEqual(ask("peaks over 5 mi"), [el(">", 5)], "a unit not its own: not elevation");
  assert.equal(ask("high peaks"), null, "its words alone, no number: no filter");
  // Car parks: "over 100 spaces", and over 100 alone.
  const parks = { id: "L2", label: "car parks", tags: { amenity: "parking" } };
  const pf = fieldsFor(parks);
  const cap = [{ field: "numbers.capacity", op: ">", value: 100 }];
  assert.deepEqual(filterRequest("car parks with more than 100 spaces", [{ layer: parks, fields: pf }]).where, cap);
  assert.deepEqual(filterRequest("car parks over 100", [{ layer: parks, fields: pf }]).where, cap);
});
