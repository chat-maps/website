import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldsFor } from "../js/map/plugins/index.js";
import { layerSummary, sortItems, sizeSorts, popSorts, popOf, bboxOf, pointOn, thingCount } from "../js/map/core/layerbar.js";
import { joinPieces } from "../js/map/core/joined.js";
import { measure } from "../js/shared/measure.js";
import { titleOf } from "../js/map/core/featureinfo.js";
import { throughPlugins, SKI_RUNS, LIFTS } from "./plugins.helper.mjs";

const line = (id, props, coords, type = "way") => ({ type: "Feature", properties: { "@type": type, "@id": id, ...props }, geometry: { type: "LineString", coordinates: coords } });
const point = (id, props, c) => ({ type: "Feature", properties: { "@type": "node", "@id": id, ...props }, geometry: { type: "Point", coordinates: c } });
const fc = (...features) => measure(joinPieces({ type: "FeatureCollection", features }));

test("a run in pieces with its route relation is one row, not a row for the relation too", () => {
  const red = { "piste:type": "downhill", "piste:difficulty": "intermediate", "_pistes.difficulty": "intermediate", _c: "#dc2626" };
  const s = layerSummary(fc(
    line(1, { name: "Les Combes", ...red }, [[6.80, 46.25], [6.80, 46.251]]),
    line(2, { name: "Les Combes", ...red }, [[6.80, 46.251], [6.80, 46.252]]),
    line(9, { name: "Les Combes", type: "route", route: "piste" }, [[6.80, 46.25], [6.80, 46.251], [6.80, 46.252]], "relation"),
  ), { colorBy: "pistes.difficulty" }, { fields: fieldsFor({ tags: { "piste:type": "downhill" } }, [6.7, 46.2, 6.9, 46.3]) });
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].name, "Les Combes");
  assert.equal(s.items[0].category.id, "intermediate");
  assert.equal(s.items[0].color, "#dc2626");
  assert.ok(Math.abs(s.items[0].length - 222) < 3, s.items[0].length);
  assert.deepEqual(s.categories.map((c) => [c.id, c.n]), [["intermediate", 1]]);
});

test("things without a name are counted, not listed", () => {
  const s = layerSummary(fc(point(1, { amenity: "bench" }, [0, 0]), point(2, { amenity: "bench" }, [1, 1]), point(3, { amenity: "bench", name: "Ann's bench" }, [2, 2])));
  assert.deepEqual(s.items.map((i) => i.name), ["Ann's bench"]);
  assert.equal(s.unnamed, 2);
});

test("a bus route's two directions are one row", () => {
  const r = { type: "route", route: "bus", ref: "7", name: "King", colour: "#ff0000" };
  const s = layerSummary(fc(
    line(1, r, [[0, 0], [0, 0.01]], "relation"),
    line(2, r, [[0, 0.01], [0, 0]], "relation"),
    line(3, { ...r, ref: "8", name: "Fairway" }, [[1, 0], [1, 0.01]], "relation"),
  ));
  assert.deepEqual(s.items.map((i) => i.name).sort(), ["7 · King", "8 · Fairway"]);
});

test("a row's facts: an address and opening hours, a lift's capacity", async () => {
  const s = layerSummary(fc(
    point(1, { name: "Library", "addr:housenumber": "85", "addr:street": "Queen St", opening_hours: "Mo-Fr 10:00-20:00", website: "https://example.org" }, [0, 0]),
  ));
  assert.deepEqual(Object.fromEntries(s.items.map((i) => [i.name, i.facts])).Library, ["85 Queen St", "Mo-Fr 10:00-20:00"]);
  // A lift's, from its plugin's rows (js/map/plugins/lifts/).
  const lift = line(2, { name: "Super Châtel", aerialway: "gondola", "aerialway:capacity": "2400", "aerialway:duration": "6" }, [[0, 0], [0, 0.01]]);
  const { fields } = await throughPlugins([lift], LIFTS);
  assert.deepEqual(layerSummary(fc(lift), {}, { fields }).items[0].facts, ["2,400 people an hour", "6 min"]);
});

test("a ski run down a road is titled by the run, not the road's ref", async () => {
  const run = { type: "Feature", properties: { name: "La Belette", ref: "D 228A", highway: "tertiary", "piste:type": "downhill" }, geometry: null };
  await throughPlugins([run], SKI_RUNS);
  assert.equal(titleOf(run.properties), "La Belette");
  assert.equal(titleOf({ name: "King Street", ref: "8", highway: "primary" }), "8 · King Street");
});

test("sorting: longest, by name, by height, by category", () => {
  const items = [{ name: "b", length: 10, category: { id: "easy" } }, { name: "a", length: 30, category: { id: "advanced" } }, { name: "c", length: 20, category: { id: "novice" } }];
  assert.deepEqual(sortItems(items, "size").map((i) => i.name), ["a", "c", "b"]);
  assert.deepEqual(sortItems(items, "name").map((i) => i.name), ["a", "b", "c"]);
  const h = { a: 100, b: 300 };
  assert.deepEqual(sortItems(items, "height", { heightOf: (i) => h[i.name] ?? null }).map((i) => i.name), ["b", "a", "c"]);
  assert.deepEqual(sortItems(items, "category", { categories: [{ id: "novice" }, { id: "easy" }, { id: "advanced" }] }).map((i) => i.name), ["c", "b", "a"]);
});

test("bbox and a point on a feature", () => {
  const l = line(1, {}, [[0, 0], [1, 2], [3, 1]]);
  assert.deepEqual(bboxOf([l, point(2, {}, [-1, 5])]), [-1, 0, 3, 5]);
  assert.deepEqual(pointOn(l), [1, 2]);
  const sq = { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] } };
  const p = pointOn(sq);
  assert.ok(Math.abs(p[0] - 1) < 0.05 && Math.abs(p[1] - 1) < 0.05, p);
});

test("sorting by name skips a leading article: the, a, an, la, le, les, des, l'", async () => {
  const { sortName } = await import("../js/map/core/layerbar.js");
  const items = ["Les Combes", "L'Écureuil", "La Belette", "The Commons", "Barbossine", "Leiche", "Lac Vert", "Des Moines"].map((name) => ({ name }));
  assert.deepEqual(sortItems(items, "name").map((i) => i.name), ["Barbossine", "La Belette", "Les Combes", "The Commons", "L'Écureuil", "Lac Vert", "Leiche", "Des Moines"]);
  assert.equal(sortName("La"), "La"); // a name that's only an article stays
});

test("in view: any of it inside the box, the parts outside the area not counted", async () => {
  const { inBox } = await import("../js/map/core/layerbar.js");
  const it = { features: [line(1, {}, [[0, 0], [1, 1]]), line(1, { _outside: true }, [[1, 1], [5, 5]])] };
  assert.equal(inBox(it, [0.5, 0.5, 2, 2]), true);
  assert.equal(inBox({ ...it }, [3, 3, 6, 6]), false);
});

test("lifts by lowest base: where you'd start", () => {
  const items = [{ name: "Top", length: 1 }, { name: "Village", length: 1 }, { name: "Unmeasured", length: 1 }];
  const low = { Top: 1900, Village: 1180 };
  const fields = fieldsFor({ tags: { aerialway: "chair_lift" } });
  assert.deepEqual(sortItems(items, "field:lifts.base", { lowOf: (i) => low[i.name] ?? null, fields }).map((i) => i.name), ["Village", "Top", "Unmeasured"]);
});

// Counts (issue #242): a trail in pieces is one thing, as the list has it.
test("counts: pieces that join up are one thing; a way cut at the outline is one", () => {
  const way = (id, name, coords) => ({ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: { "@type": "way", "@id": id, ...(name ? { name } : {}) } });
  const fc = { type: "FeatureCollection", features: [
    way(1, "Spurline Trail", [[0, 0], [0, 1]]), way(2, "Spurline Trail", [[0, 1], [0, 2]]), way(3, "Spurline Trail", [[0, 2], [0, 3]]),
    way(4, "Iron Horse Trail", [[5, 0], [5, 1]]),
    way(5, null, [[9, 0], [9, 1]]), way(5, null, [[9, 1.5], [9, 2]]), // one way, cut in two at the area's outline
  ] };
  joinPieces(fc);
  assert.equal(thingCount(fc.features), 3);
});

test("points named as an area, inside it, are listed in its row; the map keeps them (issue #355)", () => {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  const park = { type: "Feature", properties: { "@type": "relation", "@id": 9, name: "Algonquin", leisure: "nature_reserve" }, geometry: { type: "Polygon", coordinates: [ring] } };
  const s = layerSummary(fc(
    park,
    point(1, { name: "Algonquin", leisure: "nature_reserve" }, [0.5, 0.5]),
    point(2, { name: "Algonquin", leisure: "nature_reserve" }, [0.2, 0.7]),
    point(3, { name: "Algonquin", leisure: "nature_reserve" }, [5, 5]), // not in it: its own row
    point(4, { name: "Petroglyphs", leisure: "nature_reserve" }, [0.3, 0.3]), // another name: its own row
  ));
  assert.deepEqual(s.items.map((i) => i.name).sort(), ["Algonquin", "Algonquin", "Petroglyphs"]);
  const row = s.items.find((i) => i.points);
  assert.equal(row.points, 2);
  assert.equal(row.rep, row.features.find((f) => f.properties["@type"] === "relation"));
  assert.deepEqual(row.features.map((f) => f.properties["@id"]).sort(), [1, 2, 9]);
  assert.equal(row.facts[0], "area + 2 points");
});

test("sorted by size as most things are: largest, though a few are lines (issue #355)", () => {
  const areas = Array.from({ length: 9 }, (_, i) => ({ name: `a${i}`, area: 1000 * (i + 1) }));
  assert.deepEqual(sizeSorts([...areas, { name: "l", length: 5000 }]), [["area", "largest"]]);
  assert.deepEqual(sizeSorts([...areas.slice(0, 4), { name: "l", length: 5000 }]), [["area", "largest"], ["length", "longest"]]);
  assert.deepEqual(sizeSorts([{ name: "l", length: 5 }]), [["length", "longest"]]);
  assert.deepEqual(sizeSorts([{ name: "x" }]), []);
  const mixed = [{ name: "l", length: 1e9 }, { name: "a", area: 5 }, { name: "b", area: 50 }];
  assert.deepEqual(sortItems(mixed, "area").map((i) => i.name), ["b", "a", "l"]);
  assert.deepEqual(sortItems(mixed, "length").map((i) => i.name), ["l", "b", "a"]);
});

test("a chain's branch, an artwork's artist and a defibrillator's spot come first under the name", () => {
  const facts = (props) => layerSummary(fc(point(1, { name: "X", ...props }, [0, 0])), {}, { fields: [] }).items[0].facts;
  assert.deepEqual(facts({ amenity: "fast_food", brand: "Tim Hortons", branch: "King & Weber", "addr:housenumber": "1", "addr:street": "King St" }), ["King & Weber", "1 King St"]);
  assert.deepEqual(facts({ tourism: "artwork", artist_name: "Jane Doe", inscription: "To the river" }), ["Jane Doe"], "the inscription in the popup only");
  assert.deepEqual(facts({ emergency: "defibrillator", "defibrillator:location": "in the lobby" }), ["in the lobby"]);
});

test("best known (#1313): by popularity, the ones with none after by name; offered where enough have one", () => {
  const it = (name, ...pops) => ({ name, features: pops.map((p) => ({ properties: p === undefined ? {} : { "@pop": String(p) } })) });
  const items = [it("Zed", 10), it("Alpha"), it("Pearson", 57, 20), it("Beta", 0), it("Trudeau", 55)];
  assert.equal(popOf(items[2]), 57, "the most of its features'");
  assert.equal(popOf(items[3]), null, "0 is none");
  assert.deepEqual(sortItems(items, "pop").map((i) => i.name), ["Pearson", "Trudeau", "Zed", "Alpha", "Beta"]);
  const known = (k, n) => [...Array(k)].map((_, i) => it(`k${i}`, i + 1)).concat([...Array(n - k)].map((_, i) => it(`u${i}`)));
  assert.deepEqual(popSorts(known(5, 25)), { sorts: [["pop", "best known"]], leads: false }, "a fifth");
  assert.deepEqual(popSorts(known(5, 26)), { sorts: [], leads: false }, "less than a fifth");
  assert.deepEqual(popSorts(known(4, 4)), { sorts: [], leads: false }, "fewer than 5");
  assert.deepEqual(popSorts(known(8, 20)), { sorts: [["pop", "best known"]], leads: true }, "40%: first");
  assert.equal(popSorts(known(7, 20)).leads, false, "35%");
});

test("an airport's code (#1314): the first fact, under its name", () => {
  const ap = (id, name, tags) => ({ type: "Feature", id, properties: { "@id": id, "@type": "node", aeroway: "aerodrome", name, ...tags }, geometry: { type: "Point", coordinates: [-79 - id / 10, 43] } });
  const s = layerSummary({ type: "FeatureCollection", features: [ap(1, "Toronto Pearson International Airport", { iata: "YYZ", icao: "CYYZ", operator: "GTAA" }), ap(2, "Brampton Airport", { icao: "CNC3" }), ap(3, "Mount Pleasant Airport", {})] });
  const by = Object.fromEntries(s.items.map((i) => [i.name, i.facts]));
  assert.equal(by["Toronto Pearson International Airport"][0], "YYZ", "IATA's, before the operator");
  assert.ok(by["Toronto Pearson International Airport"].includes("GTAA"));
  assert.equal(by["Brampton Airport"][0], "CNC3", "else ICAO's");
  assert.ok(!by["Mount Pleasant Airport"].some((f) => /^[A-Z0-9]{3,4}$/.test(f)), "none");
});
