// Places suggested as you type the area in a chat message (issue #82):
// where the place's name starts (js/map/core/placeslot.js), and the place picked
// being the one the message means (js/map/core/interpret.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { placeSlot, placesFirst, layerSuggestions } from "../js/map/core/placeslot.js";
import { localPlacesFetch } from "../tools/local-places.mjs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { searchPlaces, NEARBY_KM } from "../js/shared/places.js";

const slot = (text) => {
  const s = placeSlot(text);
  return s && [s.typed, s.after, text.slice(0, s.start)];
};

test("the place being typed: after in/at/near/around, the words that move the map, add, and 'and'", () => {
  assert.deepEqual(slot("parks in wat"), ["wat", "in", "parks in "]);
  assert.deepEqual(slot("cafés near Kitch"), ["Kitch", "in", "cafés near "]);
  assert.deepEqual(slot("ski runs at whistler bl"), ["whistler bl", "in", "ski runs at "]);
  assert.deepEqual(slot("zoom to tor"), ["tor", "move", "zoom to "]);
  assert.deepEqual(slot("move the map to Chât"), ["Chât", "move", "move the map to "]);
  assert.deepEqual(slot("map of par"), ["par", "move", "map of "]);
  assert.deepEqual(slot("please go to gue"), ["gue", "move", "please go to "]);
  assert.deepEqual(slot("goto gue"), ["gue", "move", "goto "]);
  assert.deepEqual(slot("add wat"), ["wat", "add", "add "]);
  assert.deepEqual(slot("parks in guelph and kitch"), ["kitch", "and", "parks in guelph and "]);
  assert.deepEqual(slot("parks in Waterloo, ont"), ["Waterloo, ont", "in", "parks in "], "a comma narrows, it doesn't start another");
});

test("no place being typed: no slot, a letter only, or a sentence", () => {
  for (const text of ["parks", "parks and trails", "parks in", "parks in w", "parks in ", "zoom to", "bike lanes in the area with the most riders now"]) assert.equal(placeSlot(text), null, text);
  assert.equal(placeSlot("parks and trails and"), null);
});

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const places = localPlacesFetch();
const near = [-80.5, 43.45]; // Kitchener: "waterloo" alone is Waterloo, Ontario
const iowa = (await searchPlaces("waterloo iowa", { fetch: places, limit: 1 }))[0];

test("a place picked is the one the message means, not the nearest of that name", async () => {
  assert.equal(iowa.osm, "r129219");
  for (const text of ["zoom to Waterloo", "parks in Waterloo", "map of Waterloo"]) {
    const spec = emptySpec();
    await interpret({ catalog, spec, text, near, fetch: places, picked: [iowa] });
    assert.deepEqual(spec.places.map((p) => [p.osm, p.name]), [["r129219", "Waterloo"]], text);
    assert.equal("picked" in spec.places[0], false, "not kept with the map");
  }
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "zoom to Waterloo", near, fetch: places });
  assert.equal(spec.places[0].osm, "r2062154", "without it: the nearest");
});

test("a place picked of the same name as the area's moves the map there (#301)", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "zoom to Waterloo", near, fetch: places });
  assert.equal(spec.places[0].osm, "r2062154", "in Waterloo, Ontario");
  for (const text of ["go to Waterloo", "zoom to Waterloo"]) {
    const s = structuredClone(spec);
    const { changes } = await interpret({ catalog, spec: s, text, near, fetch: places, picked: [iowa] });
    assert.deepEqual(s.places.map((p) => p.osm), ["r129219"], text);
    assert.ok(changes.placesChanged, text);
  }
  // Said again without a pick, or the one picked being the area's: nothing to change.
  for (const picked of [[], [spec.places[0]]]) {
    const s = structuredClone(spec);
    const { changes } = await interpret({ catalog, spec: s, text: "go to Waterloo", near, fetch: places, picked });
    assert.equal(changes.placesChanged, false);
    assert.equal(s.places[0].osm, "r2062154");
  }
});

test("'add <place>' adds the place picked; places picked but no longer said don't count", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "parks in Guelph", near, fetch: places });
  await interpret({ catalog, spec, text: "add Waterloo", near, fetch: places, picked: [iowa] });
  assert.deepEqual(spec.places.map((p) => p.osm), [spec.places[0].osm, "r129219"]);
  assert.equal(spec.places[0].name, "Guelph");
  const s2 = emptySpec();
  await interpret({ catalog, spec: s2, text: "parks in Guelph", near, fetch: places, picked: [iowa] });
  assert.deepEqual(s2.places.map((p) => p.name), ["Guelph"]);
});

test("several places, one of them picked", async () => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "parks in Guelph and Waterloo", near, fetch: places, picked: [iowa] });
  assert.deepEqual(spec.places.map((p) => [p.name, p.osm === "r129219"]), [["Guelph", false], ["Waterloo", true]]);
});

test("places go first, even after 'add', unless the words read as a layer as spelt", () => {
  for (const text of ["add wat", "add kitch", "add toro", "add guelph", "add paris", "add rome", "parks in par", "zoom to par", "parks in Parks"]) assert.equal(placesFirst(placeSlot(text), catalog), true, text);
  for (const text of ["add parks", "add park", "add schools", "add bike lanes", "add cafes", "add water"]) assert.equal(placesFirst(placeSlot(text), catalog), false, text);
});

test("layers to suggest after 'add', from the start of what's typed: the app's own first", () => {
  const names = (typed) => layerSuggestions(catalog, typed).map((c) => c.name);
  assert.equal(names("par")[0], "Parks");
  assert.equal(names("parks")[0], "Parks");
  assert.deepEqual(names("groc"), ["Grocery stores"].concat(names("groc").slice(1)));
  assert.equal(names("bike la")[0], "Bike lanes and cycleways");
  assert.equal(names("schoo")[0], "Schools");
  assert.ok(names("par").length <= 3);
  assert.deepEqual(names("p"), [], "a letter is too little");
  assert.deepEqual(names("zzqx"), []);
});

test("places to add to an area are near it: Guelph and Cambridge from Kitchener, not Schenectady", async () => {
  const kitchener = (await searchPlaces("kitchener", { fetch: places, near, limit: 1 }))[0];
  const within = { bbox: kitchener.bbox, km: NEARBY_KM };
  const names = async (q) => (await searchPlaces(q, { fetch: places, near, within })).map((p) => `${p.name}, ${p.context}`);
  assert.equal((await names("gue"))[0], "Guelph, Ontario, Canada");
  assert.equal((await names("cam"))[0], "Cambridge, Ontario, Canada");
  assert.ok((await names("wat")).includes("Waterloo, Ontario, Canada"));
  assert.ok(!(await names("wat")).some((n) => /Iowa|Belgium|England/.test(n)));
  // Nearby parks (Schneider's Bush, in Wilmot), not Schenectady.
  assert.ok((await names("sch")).every((n) => n.endsWith("Ontario, Canada")));
  assert.ok((await searchPlaces("sch", { fetch: places, near })).length, "with no area: anywhere");
});

test("reservoirs are one layer, whichever way they're tagged", async () => {
  assert.deepEqual(layerSuggestions(catalog, "reservoir").map((c) => c.name).filter((n) => n.startsWith("Reservoir")), ["Reservoirs"]);
  const spec = emptySpec();
  await interpret({ catalog, spec, text: "add reservoirs", fetch: places });
  assert.deepEqual(spec.layers.map((l) => [l.tags, l.also]), [[{ natural: "water", water: "reservoir" }, [{ landuse: "reservoir" }]]]);
});

test("no place being typed: a colour after 'in' ('lakes in blue'), as the chat reads it", () => {
  for (const t of ["lakes in blue", "parks in light green", "buses in Purple", "schools in #f00"]) assert.equal(placeSlot(t), null, t);
  // Not a colour whole: a place still.
  assert.equal(placeSlot("parks in red deer")?.typed, "red deer");
  assert.equal(placeSlot("lakes in blu")?.typed, "blu");
  assert.equal(placeSlot("zoom to orange")?.typed, "orange", "moving the map: a place");
});
