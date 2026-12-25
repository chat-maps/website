// Tests for the rule-based request reader. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog, parseTagGuess } from "../js/map/core/catalog.js";
import { emptySpec, featureToLayer, syncCounter, applyActions } from "../js/map/core/spec.js";
import { parseRequest, isUndo, isStartOver } from "../js/map/core/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

// A map with the given [label, osm] layers, as L1, L2…
function mapWith(...layers) {
  const spec = emptySpec();
  layers.forEach(([label, osm], i) => {
    const l = featureToLayer(catalog, { phrase: label, osm }, i);
    l.id = `L${i + 1}`;
    l.tags = parseTagGuess(osm);
    spec.layers.push(l);
  });
  syncCounter(spec);
  return spec;
}
const three = () => mapWith(["parks", "leisure=park"], ["schools", "amenity=school"], ["bus routes", "type=route route=bus"]);
const ops = (r) => r && r.actions.map((a) => [a.op, a.layer, a.what, a.osm, a.color, a.width, a.on, a.labels].filter((x) => x !== undefined && x !== "").join(" "));

test("adds the things named", () => {
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "show schools")), ["add schools amenity=school false"]);
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "bus routes and bus stops")), ["add bus routes type=route route=bus false", "add bus stops highway=bus_stop false"]);
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "schools with their names")), ["add schools amenity=school true"]);
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "libary")), ["add libary amenity=library false"]);
});

test("styles, labels, replaces and removes layers already on the map", () => {
  assert.deepEqual(ops(parseRequest(catalog, three(), "make the bus routes thicker and orange")), ["color L3 orange", "width L3 thicker"]);
  assert.deepEqual(ops(parseRequest(catalog, three(), "make the parks blue and the schools red")), ["color L1 blue", "color L2 red"]);
  assert.deepEqual(ops(parseRequest(catalog, three(), "label the schools")), ["labels L2 true"]);
  assert.deepEqual(ops(parseRequest(catalog, three(), "the blue one should be black")), ["color L2 black"]);
  assert.deepEqual(ops(parseRequest(catalog, three(), "swap the schools for libraries")), ["replace L2 libraries amenity=library"]);
  assert.deepEqual(ops(parseRequest(catalog, three(), "delete the parks and schools")), ["remove L1", "remove L2"]);
});

test("a follow-up with no layer named goes to the layers the last message changed", () => {
  const spec = mapWith(["transit routes", "type=route route=bus"], ["transit stops", "public_transport=platform"]);
  spec.recent = ["L2"];
  assert.deepEqual(ops(parseRequest(catalog, spec, "actually purple")), ["color L2 purple"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "make them thicker")), ["width L2 thicker"]);
  // Without that, two layers and no name is too vague.
  delete spec.recent;
  assert.equal(parseRequest(catalog, spec, "actually purple"), null);
});

test("same colour as another layer", () => {
  const spec = three();
  spec.layers[0].style.color = "#16a34a";
  spec.recent = ["L3"];
  assert.deepEqual(ops(parseRequest(catalog, spec, "same color as parks")), ["color L3 #16a34a"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "make the schools the same colour as the parks")), ["color L2 #16a34a"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "make the schools match the parks")), ["color L2 #16a34a"]);
});

test("for removing or restyling, a catalog alternative to a layer's concept counts as that layer", () => {
  const spec = mapWith(["parks", "leisure=park"], ["cemeteries", "landuse=cemetery"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "hide graveyards")), ["remove L2"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "make the graveyards grey")), ["color L2 grey"]);
  // Adding one is still a new layer.
  assert.deepEqual(ops(parseRequest(catalog, spec, "show graveyards")), ["add graveyards amenity=grave_yard false"]);
});

test("a number after a thing picks one by its ref", () => {
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "show bus route 7")), ["add bus route 7 type=route route=bus ref=7 false"]);
  // With a "bus routes" layer on the map: its label mustn't take the words
  // first (only layers found by name are matched by whole label up front).
  assert.deepEqual(ops(parseRequest(catalog, three(), "bus route 7 in green")), ["add bus route 7 type=route route=bus ref=7 green false"]);
});

test("one run of unknown words in a plain request is a name to look up", () => {
  assert.deepEqual(parseRequest(catalog, three(), "show the ixpress"), { area: [], actions: [], lookup: { name: "ixpress", color: "" } });
  assert.deepEqual(parseRequest(catalog, three(), "add the ion in purple").lookup, { name: "ion", color: "purple" });
  // Not with a verb that acts on layers, a known thing, or unknown words apart.
  assert.equal(parseRequest(catalog, three(), "remove the ixpress"), null);
  assert.equal(parseRequest(catalog, three(), "show the ixpress and parks"), null);
  // Brand names: as a name to look up, even when their words mean things.
  assert.deepEqual(parseRequest(catalog, three(), "show mcdonalds").lookup, { name: "mcdonalds", color: "" });
  // A name that ends in a thing ("Victoria Park", "Fairview Park Mall"): the whole of it.
  assert.deepEqual(parseRequest(catalog, three(), "show victoria park"), { area: [], actions: [], lookup: { name: "victoria park", color: "", like: [{ leisure: "park" }] } });
  assert.equal(parseRequest(catalog, three(), "fairview park mall").lookup.name, "fairview park mall");
  assert.deepEqual([parseRequest(catalog, three(), "show iron horse trail in red").lookup].map(({ name, color }) => [name, color]), [["iron horse trail", "red"]]);
  // (Not with other things, or a thing before the unknown words.)
  assert.equal(parseRequest(catalog, three(), "show victoria park and schools"), null);
  assert.equal(parseRequest(catalog, three(), "show parks victoria"), null);
  assert.deepEqual(parseRequest(catalog, three(), "show burger king in red").alsoName, { name: "burger king", color: "red", area: [] });
  // A place right after a thing may be part of the name ("burger" + King, Ontario).
  const king = parseRequest(catalog, three(), "show burger king", [{ name: "King", context: "Ontario, Canada", osm: "r1", said: "king" }]);
  assert.deepEqual(king.area, ["King, Ontario, Canada"]);
  assert.deepEqual(king.alsoName, { name: "burger king", color: "", area: [] });
  // Words that are together one thing: a kind first (#1023). Not one said twice.
  assert.equal(parseRequest(catalog, emptySpec(), "bus routes").alsoName.kind, true);
  assert.equal(parseRequest(catalog, emptySpec(), "pizza pizza").alsoName.kind, undefined);
  assert.equal(parseRequest(catalog, emptySpec(), "parks and schools").alsoName, undefined);
  assert.equal(parseRequest(catalog, three(), "show home depot").alsoName.name, "home depot");
  assert.equal(parseRequest(catalog, emptySpec(), "parks, schools").alsoName, undefined);
  // A layer found by name is referred to by its name, words and all.
  const depot = emptySpec();
  depot.layers.push({ id: "L1", label: "The Home Depot", conceptId: null, tags: { brand: "The Home Depot" }, style: { visible: true } });
  assert.deepEqual(parseRequest(catalog, depot, "label the home depot").actions, [{ op: "labels", layer: "L1", on: true }]);
  // Brand layers, however the brand is typed: with or without the apostrophe.
  const brands = emptySpec();
  brands.layers.push(
    { id: "L1", label: "McDonald's", conceptId: null, tags: { brand: "McDonald's" }, style: { visible: true } },
    { id: "L2", label: "Burger King", conceptId: null, tags: { brand: "Burger King" }, style: { visible: true } },
  );
  assert.deepEqual(parseRequest(catalog, brands, "make mcdonalds red").actions, [{ op: "color", layer: "L1", color: "red" }]);
  assert.deepEqual(parseRequest(catalog, brands, "make the mcdonald's red").actions, [{ op: "color", layer: "L1", color: "red" }]);
  assert.deepEqual(parseRequest(catalog, brands, "make burger king green").actions, [{ op: "color", layer: "L2", color: "green" }]);
  assert.deepEqual(parseRequest(catalog, brands, "remove burger king").actions, [{ op: "remove", layer: "L2" }]);
  assert.equal(parseRequest(catalog, three(), "show foo and bar"), null);
});

test("generic words like 'boundaries' name nothing on their own", () => {
  const spec = mapWith(["municipal boundaries", "boundary=administrative admin_level=8"]);
  assert.deepEqual(ops(parseRequest(catalog, spec, "add federal riding boundaries")), ["add federal riding boundary=political false"]);
});

test("small talk changes nothing; anything unknown isn't understood", () => {
  assert.deepEqual(parseRequest(catalog, three(), "thanks!"), { area: [], actions: [] });
  assert.equal(parseRequest(catalog, three(), "how do i export this?"), null);
  assert.equal(parseRequest(catalog, emptySpec(), "parcs et écoles"), null);
  assert.deepEqual(ops(parseRequest(catalog, three(), "i don't need the parks anymore")), ["remove L1"]);
});

test("isStartOver: reset and its kin (a new map, with its own chat and log), not removing some things", () => {
  for (const t of ["reset", "Reset the map", "start over", "clear the map", "remove everything", "new map please"]) assert.ok(isStartOver(t), t);
  for (const t of ["remove all layers", "reset the filters", "clear the parks", "remove the parks"]) assert.ok(!isStartOver(t), t);
});

test("isUndo recognises asking to undo, not other uses of the words", () => {
  for (const t of ["undo", "undo that", "Undo!", "please undo the last change", "go back", "oops, revert that", "take that back"]) assert.ok(isUndo(t), t);
  for (const t of ["make the parks green", "go back to the parks map and label them", "back roads"]) assert.ok(!isUndo(t), t);
});

test("words of one concept read as it, in either spelling", () => {
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "show movie theatres")), ["add movie theatres amenity=cinema false"]);
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "show the theatres")), ["add theatres amenity=theatre false"]);
  // Not across "and".
  assert.ok(ops(parseRequest(catalog, emptySpec(), "museums and art galleries"))?.length !== 1);
});

test("request words aren't a thing even when a catalog term ('take off')", () => {
  assert.deepEqual(ops(parseRequest(catalog, three(), "take off the bus routes")), ["remove L3"]);
});

test("terms that merely contain such a word still count", () => {
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "show off leash areas")).length, 1);
  assert.match(ops(parseRequest(catalog, emptySpec(), "show off ramps"))[0], /^add off ramps highway=/);
});

test("route layers start in each route's own colour; asking for one colour turns that off", async () => {
  const { applyActions } = await import("../js/map/core/spec.js");
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "show bus routes"), "");
  assert.equal(spec.layers[0].style.routeColors, true);
  applyActions(catalog, spec, parseRequest(catalog, spec, "make them red"), "");
  assert.equal(spec.layers[0].style.routeColors, false);
  const s2 = emptySpec();
  applyActions(catalog, s2, parseRequest(catalog, s2, "show bus routes in blue"), "");
  assert.equal(s2.layers[0].style.routeColors, false);
});

test("one word of a longer catalog term isn't enough: 'hospitals' are hospitals, 'animal hospitals' vets", () => {
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "hospitals")), ["add hospitals amenity=hospital false"]);
  assert.deepEqual(ops(parseRequest(catalog, emptySpec(), "animal hospitals")), ["add animal hospitals amenity=veterinary false"]);
});

test("suggestions for a message not understood come from its words, minus asking words and colours", async () => {
  const { suggest } = await import("../js/map/core/interpret.js");
  assert.deepEqual(suggest(catalog, "show sushi places").map((c) => c.name), ["Sushi Fast Food", "Sushi Restaurant"]);
  assert.ok(!suggest(catalog, "highlight the hospitals in red").some((c) => /buoy/i.test(c.name)));
  assert.deepEqual(suggest(catalog, "please"), []);
});

test("catalog entries that differ in one tag's value read as one thing: sushi places, pizza", () => {
  const spec = emptySpec();
  const r = parseRequest(catalog, spec, "show sushi places");
  assert.equal(r.lookup, undefined);
  assert.deepEqual(ops(r), ["add sushi amenity=fast_food|restaurant cuisine=sushi false"]);
  applyActions(catalog, spec, r, "show sushi places");
  assert.deepEqual(spec.layers[0].tags, { amenity: ["fast_food", "restaurant"], cuisine: "sushi" });
  assert.match(ops(parseRequest(catalog, emptySpec(), "pizza"))[0], /cuisine=pizza/);
});

test("a removal not understood offers the map's layers to remove, not things to add", async () => {
  const { suggest } = await import("../js/map/core/interpret.js");
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "show parks and swimming pools and schools"), "");
  const ids = Object.fromEntries(spec.layers.map((l) => [l.conceptName, l.id]));
  const ask = async (text) => suggest(catalog, text, spec);
  // Words that point to a layer: that layer.
  const pools = await ask("please get rid of those blasted swimming thingamajigs");
  assert.deepEqual(pools.map((s) => s.remove), [ids["Public swimming pools"]]);
  // Words that point to none: every layer.
  assert.equal((await ask("remove the wibbles")).length, 3);
  assert.ok((await ask("remove the wibbles")).every((s) => s.remove));
  // Not a removal: catalog suggestions as before.
  assert.ok((await ask("show sushi places")).every((s) => !s.remove && s.tags));
});

test("starting over clears the layers and pins, keeping the area, and undo can bring them back", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "parks and schools"), "");
  spec.pins.push({ lng: 0, lat: 0, label: "x" });
  spec.places = ["Guelph"];
  for (const t of ["reset", "start over", "clear the map", "remove everything", "new map", "Start fresh!"]) {
    assert.deepEqual(parseRequest(catalog, spec, t).actions, [{ op: "clear", pins: true }], t);
  }
  assert.deepEqual(parseRequest(catalog, spec, "remove all layers").actions, [{ op: "clear", pins: false }]);
  const s = structuredClone(spec);
  const ch = applyActions(catalog, s, parseRequest(catalog, s, "reset"), "reset");
  assert.equal(s.layers.length, 0);
  assert.equal(s.pins.length, 0);
  assert.deepEqual(s.places, ["Guelph"]);
  assert.match(ch.notes.join(), /removed 2 layers and 1 pin/);
  const s2 = structuredClone(spec);
  applyActions(catalog, s2, parseRequest(catalog, s2, "remove all layers"), "");
  assert.equal(s2.pins.length, 1);
  // Not a clear: removing one thing still removes one thing.
  assert.deepEqual(parseRequest(catalog, spec, "remove the parks").actions.map((a) => a.op), ["remove"]);
});

test("“all of them” after suggestion buttons means every one", async () => {
  const { isAllOfThem } = await import("../js/map/core/parse.js");
  for (const t of ["all of them", "All", "both", "all of those", "add all of them", "every one", "everything please", "the lot"]) assert.ok(isAllOfThem(t), t);
  for (const t of ["all parks", "remove all pins", "all bus routes", "them"]) assert.ok(!isAllOfThem(t), t);
});

test("ski lifts (every kind) and ski runs; a single kind of lift is still that kind", () => {
  const add = (t) => parseRequest(catalog, emptySpec(), t).actions.map((a) => a.osm);
  assert.deepEqual(add("add ski lifts"), ["aerialway=chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet"]);
  assert.deepEqual(add("ski runs"), ["piste:type=downhill"]);
  assert.deepEqual(add("pistes"), ["piste:type=downhill"]);
  assert.deepEqual(add("chairlifts"), ["aerialway=chair_lift"]);
  assert.deepEqual(add("gondolas"), ["aerialway=gondola"]);
});

test("fill on and off: \"no fill\" turns off the last layer's fill, it doesn't add a layer called fill", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "ski areas"), "ski areas");
  applyActions(catalog, spec, parseRequest(catalog, spec, "labels"), "labels");
  const l = spec.layers[0];
  assert.deepEqual(parseRequest(catalog, spec, "no fill").actions, [{ op: "fill", layer: l.id, on: false }]);
  applyActions(catalog, spec, parseRequest(catalog, spec, "no fill"), "no fill");
  assert.equal(spec.layers.length, 1);
  assert.equal(l.style.fill, false);
  for (const t of ["fill them", "fill the ski areas"]) {
    applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
    assert.equal(l.style.fill, true, t);
    applyActions(catalog, spec, parseRequest(catalog, spec, "without fill"), "without fill");
    assert.equal(l.style.fill, false);
  }
  for (const t of ["remove the fill", "hide the fill", "unfilled", "make the ski areas hollow", "outlines only"]) {
    l.style.fill = true;
    applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
    assert.equal(spec.layers.length, 1, t);
    assert.equal(l.style.fill, false, t);
  }
});

test("borders on and off, and labels only: no fill, no border", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "ski areas"), "ski areas");
  const l = spec.layers[0];
  const run = (t) => applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
  for (const off of ["no border", "no outline", "remove the border", "hide the outlines", "without borders"]) {
    l.style.outline = true;
    run(off);
    assert.equal(spec.layers.length, 1, off);
    assert.equal(l.style.outline, false, off);
    assert.equal(l.style.fill, true, off);
  }
  for (const on of ["border", "outline them", "with borders"]) {
    l.style.outline = false;
    run(on);
    assert.equal(l.style.outline, true, on);
  }
  run("outlines only");
  assert.deepEqual([l.style.fill, l.style.outline], [false, true]);
  for (const t of ["just the labels", "labels only", "only the names"]) {
    Object.assign(l.style, { fill: true, outline: true, labels: false });
    run(t);
    assert.deepEqual([l.style.fill, l.style.outline, l.style.labels], [false, false, true], t);
  }
  // Borders as a thing still are one.
  assert.equal(parseRequest(catalog, spec, "country borders").actions[0].op, "add");
});

test("style words in a message that adds a layer apply to the new layer (#5)", () => {
  const added = (t, spec = emptySpec()) => {
    const n = spec.layers.length;
    applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
    const l = spec.layers[n];
    assert.ok(l, t);
    return { fill: l.style.fill, outline: l.style.outline !== false, labels: !!l.style.labels, width: l.style.width };
  };
  for (const t of ["just label the winter sports areas", "winter sports areas, labels only", "winter sports areas with just the labels"]) {
    assert.deepEqual(added(t), { fill: false, outline: false, labels: true, width: 2 }, t);
  }
  for (const t of ["parks with no fill", "unfilled parks"]) assert.equal(added(t).fill, false, t);
  assert.deepEqual(added("parks with no border"), { fill: true, outline: false, labels: false, width: 2 });
  assert.ok(added("thick red bus routes").width > 2, "thick");
  assert.ok(added("thin bus routes").width < 2, "thin");
  // Without style words, as before.
  assert.deepEqual(added("winter sports areas"), { fill: true, outline: true, labels: false, width: 2 });
  assert.deepEqual(added("label the winter sports areas"), { fill: true, outline: true, labels: true, width: 2 });
});

test("adding a layer and restyling one on the map: each style goes to the thing it's said with", () => {
  const spec = three();
  assert.deepEqual(ops(parseRequest(catalog, spec, "add benches with no fill and make the parks thicker")), ["add benches amenity=bench false", "width L1 thicker"]);
  assert.equal(parseRequest(catalog, spec, "add benches with no fill and make the parks thicker").actions[0].fill, false);
  const r = parseRequest(catalog, spec, "make the parks unfilled and add benches");
  assert.deepEqual(ops(r), ["add benches amenity=bench false", "fill L1 false"]);
  assert.equal(r.actions[0].fill, undefined, "the benches keep their fill");
  // Colours as before (#2).
  assert.deepEqual(ops(parseRequest(catalog, spec, "make the parks red and add thick benches")), ["add benches amenity=bench thicker false", "color L1 red"]);
});

test("dashed and solid lines, for a layer on the map or a new one", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "add ski lifts"), "add ski lifts");
  assert.deepEqual(parseRequest(catalog, spec, "make ski lifts dashed").actions, [{ op: "dash", layer: spec.layers[0].id, on: true }]);
  applyActions(catalog, spec, parseRequest(catalog, spec, "make ski lifts dashed"), "make ski lifts dashed");
  assert.equal(spec.layers[0].style.dash, true);
  applyActions(catalog, spec, parseRequest(catalog, spec, "make them solid"), "make them solid");
  assert.equal(spec.layers[0].style.dash, false);
  applyActions(catalog, spec, parseRequest(catalog, spec, "dashed bike lanes"), "dashed bike lanes");
  assert.equal(spec.layers.at(-1).style.dash, true);
});

test("a change not understood to a layer on the map offers its settings, not concepts to add", async () => {
  const { suggest } = await import("../js/map/core/interpret.js");
  const spec = emptySpec();
  for (const t of ["add ski lifts", "add transit"]) applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
  const [lifts, transit] = spec.layers;
  assert.equal(parseRequest(catalog, spec, "make ski lifts darker"), null);
  assert.deepEqual(suggest(catalog, "make ski lifts darker", spec), [{ edit: lifts.id, name: "ski lifts" }]);
  assert.deepEqual(suggest(catalog, "make the transit faded", spec), [{ edit: transit.id, name: "transit" }]);
  // Naming nothing on the map: concepts, as before.
  assert.ok(suggest(catalog, "show sushi places", spec).every((c) => !c.edit));
});

test("a preset's search word next to a layer on the map isn't a new thing; what OSM calls a thing still is", () => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, "add ski lifts"), "add ski lifts");
  for (const t of ["make the ski lifts more visible", "make the ski lifts pop", "ski lifts with arrows"]) assert.equal(parseRequest(catalog, spec, t), null, t);
  assert.deepEqual(parseRequest(catalog, spec, "add hospitals too").actions.map((a) => a.osm), ["amenity=hospital"]);
  assert.deepEqual(parseRequest(catalog, emptySpec(), "pop machines").actions.map((a) => a.osm), ["amenity=vending_machine vending=drinks"]);
});

test("each colour goes to the thing it's said with, new or on the map (issue #2)", () => {
  const colours = (spec, text) => (parseRequest(catalog, spec, text)?.actions || []).map((a) => `${a.op} ${a.layer || a.what} ${a.color || "-"}`);
  const none = emptySpec();
  assert.deepEqual(colours(none, "buses in purple, trains in green"), ["add buses purple", "add trains green"]);
  assert.deepEqual(colours(none, "purple buses and green trains"), ["add buses purple", "add trains green"]);
  assert.deepEqual(colours(none, "red schools and blue parks"), ["add schools red", "add parks blue"]);
  assert.deepEqual(colours(none, "schools red, parks blue"), ["add schools red", "add parks blue"]);
  // A list said together takes the colour together.
  assert.deepEqual(colours(none, "buses and trains in purple"), ["add buses purple", "add trains purple"]);
  assert.deepEqual(colours(none, "show schools in red"), ["add schools red"]);
  // With a layer on the map: "make the parks green and add benches".
  const parks = () => mapWith(["parks", "leisure=park"]);
  assert.deepEqual(colours(parks(), "make the parks green and add benches"), ["add benches -", "color L1 green"]);
  assert.deepEqual(colours(parks(), "make the parks green and add red schools"), ["add schools red", "color L1 green"]);
  // On the map only: as before.
  assert.deepEqual(colours(three(), "make the parks blue and the schools red"), ["color L1 blue", "color L2 red"]);
  assert.deepEqual(colours(three(), "parks and schools in green"), ["color L1 green", "color L2 green"]);
});

test("hillshading on and off, alone or with a layer, and not a fill or a removal", () => {
  const spec = mapWith(["ski runs", "piste:type=downhill"]);
  const hs = (text) => (parseRequest(catalog, spec, text)?.actions || []).map((a) => `${a.op}${a.layer ? ` ${a.layer}` : ""}${a.what ? ` ${a.what}` : ""} ${a.on ?? ""}`.trim());
  for (const t of ["hillshading", "hillshade", "shaded relief", "show the terrain", "terrain shading", "topo"]) assert.deepEqual(hs(t), ["hillshade true"], t);
  for (const t of ["no hillshading", "hide the terrain", "turn off the relief", "remove the hillshading"]) assert.deepEqual(hs(t), ["hillshade false"], t);
  assert.deepEqual(hs("ski lifts with hillshading"), ["add ski lifts", "hillshade true"]);
  // "shading" alone is still a layer's fill.
  assert.deepEqual(hs("no shading"), ["fill L1 false"]);
});

test("hillshading applies to the map, with a note", () => {
  const spec = emptySpec();
  const ch = applyActions(catalog, spec, parseRequest(catalog, spec, "hillshading"), "hillshading");
  assert.equal(spec.hillshade, true);
  assert.deepEqual(ch.notes, ["hillshading on"]);
});

test("a new layer's colour isn't one the map's ski runs are drawn in: lifts beside runs aren't Easy's blue", () => {
  const spec = emptySpec();
  for (const t of ["ski runs", "ski lifts"]) applyActions(catalog, spec, parseRequest(catalog, spec, t), t);
  const [runs, lifts] = spec.layers;
  assert.equal(runs.style.colorBy, "pistes.difficulty");
  assert.ok(!["#16a34a", "#2563eb", "#dc2626", "#111111", "#ea580c"].includes(lifts.style.color), lifts.style.color);
});

test("adding a place keeps the places already there as they are, not looked up again by name", () => {
  const spec = emptySpec();
  const portes = { osm: "r123", name: "Les Portes du Soleil", context: "ski area", bbox: [6.6, 46.1, 6.9, 46.3] };
  spec.places = [portes];
  const chatel = { osm: "r104981", name: "Châtel", context: "Auvergne-Rhône-Alpes, France", bbox: [6.773, 46.203, 6.865, 46.293] };
  const r = parseRequest(catalog, spec, "add chatel", [chatel]);
  assert.deepEqual(r.area, ["Les Portes du Soleil, ski area", "Châtel, Auvergne-Rhône-Alpes, France"]);
  const ch = applyActions(catalog, spec, r, "add chatel");
  assert.equal(spec.places[0], portes, "the ski area as it was");
  assert.equal(spec.places[1], "Châtel, Auvergne-Rhône-Alpes, France"); // a name, to look up
  assert.deepEqual(ch.notes, ["area → Les Portes du Soleil, ski area; Châtel, Auvergne-Rhône-Alpes, France"]);
});

test("a faith narrows the thing after it, rather than being a thing of its own (#10)", () => {
  const add = (t) => { const spec = emptySpec(); applyActions(catalog, spec, parseRequest(catalog, spec, t), t); return spec.layers.map((l) => [l.label, l.tags]); };
  const catholic = ["catholic", "roman_catholic"];
  assert.deepEqual(add("catholic churches"), [["catholic churches", { amenity: "place_of_worship", religion: "christian", denomination: catholic }]]);
  assert.deepEqual(add("mosques and catholic churches").map(([l]) => l), ["mosques", "catholic churches"]);
  assert.deepEqual(add("catholic churches and anglican churches").map(([, t]) => t.denomination), [catholic, "anglican"]);
  assert.deepEqual(add("sunni mosques")[0][1].denomination, "sunni");
  assert.deepEqual(add("orthodox synagogues")[0][1], { amenity: "place_of_worship", religion: "jewish", denomination: "orthodox" });
  assert.ok(add("orthodox churches")[0][1].denomination.includes("greek_orthodox"));
  // Catholic schools are often tagged with only the denomination.
  assert.deepEqual(add("catholic schools"), [["catholic schools", { amenity: "school", denomination: catholic }]]);
  // Alone: its places of worship, not wayside shrines (a preset's search word).
  assert.deepEqual(add("catholic")[0][1], { amenity: "place_of_worship", denomination: catholic });
  // A faith that doesn't fit the thing isn't guessed at: only looked for as a name.
  assert.deepEqual(parseRequest(catalog, emptySpec(), "sunni churches").actions, []);
});
