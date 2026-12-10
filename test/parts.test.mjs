import { test } from "node:test";
import assert from "node:assert/strict";
import { boxOf, partSets, countOf, listable, centreOf, sectors, sampleNames, offerFor, busiest, restOf, restOutline, isBig, MAX_LISTED } from "../js/core/parts.js";

const square = (x, y, d = 1) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (osm, name, geometry, extra = {}) => ({ type: "Feature", properties: { osm, name, ...extra }, geometry });

test("isBig: 60 MB or more", () => {
  assert.equal(isBig(59e6), false);
  assert.equal(isBig(77e6), true);
});

test("partSets keeps sets of two or more covering half the place, fewest parts first", () => {
  const sets = JSON.stringify([
    { set: "L10", kind: "district", count: 3, coverage: 0.98, ids: ["r1", "r2", "r3"] },
    { set: "L8", kind: "district", count: 2, coverage: 0.82, ids: ["r4", "r5"] },
    { set: "place", kind: "neighbourhood", count: 4, coverage: 0.01, ids: ["r6", "r7", "r8", "r9"] },
  ]);
  assert.deepEqual(partSets({ sets }).map((s) => s.key), ["L8", "L10"]);
  assert.deepEqual(partSets({ sets: "not json" }), []);
});

test("partSets groups admin children by level, unless a set has that level", () => {
  const kids = [
    feature("r1", "Bromley", null, { admin_level: 8, kind: "locality" }),
    feature("r2", "Sutton", null, { admin_level: 8, kind: "locality" }),
    feature("r3", "Westminster", null, { admin_level: 8, kind: "city" }),
    feature("r4", "City", null, { admin_level: 6, kind: "city" }), // alone at its level
    feature("w5", "A park", null, { kind: "park" }), // no level
  ];
  assert.deepEqual(partSets({ sets: "[]" }, kids), [{ key: "L8", kind: "locality", ids: ["r1", "r2", "r3"] }]);
  const sets = JSON.stringify([{ set: "L8", kind: "borough", count: 2, coverage: 1, ids: ["r1", "r2"] }]);
  assert.deepEqual(partSets({ sets }, kids).map((s) => s.kind), ["borough"]);
});

test("countOf says how many, in the plural", () => {
  assert.equal(countOf(5, "district"), "5 districts");
  assert.equal(countOf(1, "ward"), "1 ward");
  assert.equal(countOf(269, "community"), "269 communities");
  assert.equal(countOf(3, "suburb"), "3 suburbs");
  assert.equal(countOf(2, "parish"), "2 parishes");
});

test("listable: sets of up to MAX_LISTED parts", () => {
  const ids = (n) => Array.from({ length: n }, (_, i) => `r${i}`);
  assert.deepEqual(listable([{ ids: ids(5) }, { ids: ids(MAX_LISTED + 1) }]).map((s) => s.ids.length), [5]);
});

test("centreOf: the outline's centre and its size", () => {
  const { centre, size } = centreOf(square(10, 0, 2));
  assert.deepEqual(centre, [11, 1]);
  assert.ok(Math.abs(size - 4 * Math.cos(Math.PI / 180)) < 1e-9); // (scaled to the latitude)
  const multi = centreOf({ type: "MultiPolygon", coordinates: [square(0, 0).coordinates, square(4, 0).coordinates] });
  assert.deepEqual(multi.centre, [2.5, 0.5]);
});

test("sampleNames: the biggest parts first", () => {
  assert.deepEqual(sampleNames([{ name: "a", size: 1 }, { name: "b", size: 3 }, { name: "c", size: 2 }, { name: "d", size: 0 }]), ["b", "c", "a"]);
});

// A grid of parts around (0, 0): the middle ones central, the rest by bearing.
const grid = (n) => {
  const out = [];
  for (let x = -n; x <= n; x++) for (let y = -n; y <= n; y++) out.push({ osm: `r${x}_${y}`, name: `${x},${y}`, centre: [x, y], size: 1 });
  return out;
};

test("sectors: Central, then the compass round from North, every part once", () => {
  const parts = grid(5);
  const s = sectors(parts);
  assert.deepEqual(s.map((x) => x.name), ["Central", "North", "Northeast", "East", "Southeast", "South", "Southwest", "West", "Northwest"]);
  assert.equal(s.reduce((n, x) => n + x.parts.length, 0), parts.length);
  assert.ok(s.find((x) => x.name === "North").parts.some((p) => p.name === "0,5"));
  assert.ok(s.find((x) => x.name === "Southwest").parts.some((p) => p.name === "-5,-5"));
  assert.ok(s[0].parts.some((p) => p.name === "0,0"));
});

test("sectors: a sector of fewer than 3 parts joins the bigger one beside it", () => {
  const parts = [
    ...Array.from({ length: 5 }, (_, i) => ({ osm: `n${i}`, name: `n${i}`, centre: [i * 0.01, 10], size: 1 })),
    ...Array.from({ length: 5 }, (_, i) => ({ osm: `s${i}`, name: `s${i}`, centre: [i * 0.01, -10], size: 1 })),
    { osm: "e", name: "e", centre: [10, 0.5], size: 1 },
  ];
  const s = sectors(parts);
  assert.ok(s.every((x) => x.parts.length >= 3));
  assert.equal(s.reduce((n, x) => n + x.parts.length, 0), parts.length);
});

test("sectors: no Central when fewer than 3 parts are near the middle", () => {
  const parts = [[0, 10], [0.1, 10], [-0.1, 10], [0, -10], [0.1, -10], [-0.1, -10]].map(([x, y], i) => ({ osm: `r${i}`, name: `${i}`, centre: [x, y], size: 1 }));
  assert.deepEqual(sectors(parts).map((x) => x.name), ["North", "South"]);
});

// A fake boundary file: features by id.
const readerOf = (fs) => {
  const by = new Map(fs.map((f) => [f.properties.osm, f]));
  return async (osm) => by.get(osm) || null;
};

test("offerFor: each set of a few parts, with its biggest names; bigger sets read when picked", async () => {
  const fine = Array.from({ length: MAX_LISTED + 1 }, (_, i) => `r${100 + i}`);
  const read = readerOf([
    feature("r1", "Toronto", square(0, 0, 10), { sets: JSON.stringify([
      { set: "L8", kind: "district", count: 2, coverage: 0.9, ids: ["r2", "r3"] },
      { set: "L10", kind: "neighbourhood", count: fine.length, coverage: 1, ids: fine },
    ]) }),
    feature("r2", "North York", square(0, 5, 5)),
    feature("r3", "York", square(0, 0, 2)),
  ]);
  const o = await offerFor("r1", { read });
  await o.ready;
  assert.deepEqual(o.choices.map((c) => [c.label, c.sample]), [["2 districts and the rest", ["North York", "York", "the rest of Toronto"]], [`${fine.length} neighbourhoods`, []]]);
  assert.equal(o.choices[1].parts, null);
  assert.deepEqual(o.choices[1].ids, fine);
  assert.deepEqual(o.choices[0].parts[0].bbox, [0, 5, 5, 10]);
});

test("offerFor: only big sets: grouped into sectors, then all of them", async () => {
  const ids = [], fs = [];
  for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y++) { ids.push(`r${ids.length + 10}`); fs.push(feature(ids.at(-1), `${x},${y}`, square(x, y, 0.5))); }
  fs.push(feature("r1", "Calgary", square(-4, -4, 9), { sets: JSON.stringify([{ set: "L10", kind: "community", count: ids.length, coverage: 0.9, ids }]) }));
  const o = await offerFor("r1", { read: readerOf(fs) });
  assert.deepEqual(o.choices.map((c) => c.label), [`All ${ids.length} communities`]); // at once
  await o.ready;
  assert.equal(o.choices[0].label.startsWith("Central: "), true);
  assert.equal(o.choices.at(-1).label, `All ${ids.length} communities`);
  assert.equal(o.choices.slice(0, -1).reduce((n, c) => n + c.parts.length, 0), ids.length);
});

test("offerFor: a place with no sets offers its admin children by level", async () => {
  const read = readerOf([
    feature("r1", "London", square(0, 0, 4), { sets: "[]", children: JSON.stringify(["r2", "r3", "w4"]) }),
    feature("r2", "Bromley", square(0, 0), { admin_level: 8, kind: "locality" }),
    feature("r3", "Sutton", square(2, 0), { admin_level: 8, kind: "locality" }),
    feature("w4", "Park", square(1, 1), { kind: "park" }),
  ]);
  const o = await offerFor("r1", { read });
  await o.ready;
  assert.deepEqual(o.choices.map((c) => c.label), ["2 localities and the rest"]);
});

test("offerFor: nothing to offer", async () => {
  assert.equal(await offerFor("r9", { read: readerOf([]) }), null);
  assert.equal(await offerFor("r1", { read: readerOf([feature("r1", "Seattle", square(0, 0), { sets: "[]" })]) }), null);
});

test("sectors: around a given middle", () => {
  const parts = grid(5);
  const s = sectors(parts, { middle: [5, 5] }); // the north-east corner
  assert.ok(s[0].name === "Central" && s[0].parts.some((p) => p.name === "5,5"));
  assert.ok(!s.some((x) => x.name === "North" || x.name === "East"));
});

test("busiest: the parts' centres weighted by their map data", async () => {
  const parts = [{ centre: [0, 0], size: 1, bbox: [-0.5, -0.5, 0.5, 0.5] }, { centre: [10, 0], size: 1, bbox: [9.5, -0.5, 10.5, 0.5] }];
  const m = await busiest(parts, async (b) => (b[0] > 5 ? 3 : 1));
  assert.ok(Math.abs(m[0] - 7.5) < 1e-9 && m[1] === 0);
});

test("restOf: the part of the place no part covers, slivers dropped", () => {
  const place = { osm: "r1", name: "Toronto", geometry: square(0, 0, 10) };
  // Parts cover all but the top 2 rows, and a sliver 0.01 wide on the right, apart from them.
  const parts = [{ osm: "r2", geometry: { type: "Polygon", coordinates: [[[0, 0], [9.99, 0], [9.99, 7], [0, 7], [0, 0]]] } }, { osm: "r3", geometry: { type: "Polygon", coordinates: [[[0, 7], [10, 7], [10, 8], [0, 8], [0, 7]]] } }];
  const rest = restOf(place, parts);
  assert.equal(rest.osm, "r1:rest");
  assert.equal(rest.name, "Rest of Toronto");
  assert.deepEqual(rest.rest, { of: "r1", minus: ["r2", "r3"] });
  assert.deepEqual(rest.bbox, [0, 8, 10, 10]);
  assert.equal(restOf(place, [{ geometry: square(0, 0, 10) }]), null); // all covered
  assert.equal(restOf(place, [{ geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 9.8], [0, 9.8], [0, 0]]] } }]), null); // 2%: too little
});

test("offerFor: a set that leaves a gap gets the rest of the place, named", async () => {
  const read = readerOf([
    feature("r1", "Toronto", square(0, 0, 10), { sets: JSON.stringify([{ set: "L8", kind: "district", count: 2, coverage: 0.8, ids: ["r2", "r3"] }]) }),
    feature("r2", "Etobicoke", square(0, 0, 5)),
    feature("r3", "Scarborough", square(5, 0, 5)),
  ]);
  const o = await offerFor("r1", { read });
  assert.deepEqual(o.choices.map((c) => c.label), ["2 districts"]); // at once, before the parts are read
  await o.ready;
  assert.equal(o.choices[0].label, "2 districts and the rest");
  assert.deepEqual(o.choices[0].sample, ["Etobicoke", "Scarborough", "the rest of Toronto"]);
  assert.equal(o.choices[0].parts.at(-1).osm, "r1:rest");
});

test("restOutline: drawn again from the boundary file as it is now", async () => {
  const read = readerOf([
    feature("r1", "Toronto", square(0, 0, 10)),
    feature("r2", "Etobicoke", square(0, 0, 5)),
    feature("r3", "Scarborough", { type: "Polygon", coordinates: [[[5, 0], [10, 0], [10, 10], [5, 10], [5, 0]]] }),
  ]);
  const g = await restOutline({ of: "r1", minus: ["r2", "r3"] }, { read });
  assert.deepEqual(g, { type: "Polygon", coordinates: g.coordinates });
  assert.deepEqual(boxOf(g), [0, 5, 5, 10]);
  // A part OSM no longer has is left out; a place it no longer has: nothing.
  assert.deepEqual(boxOf(await restOutline({ of: "r1", minus: ["r2", "r9"] }, { read })), [0, 0, 10, 10]);
  assert.equal(await restOutline({ of: "r9", minus: ["r2"] }, { read }), null);
  // Its parts cover it all now (OSM added the missing one): nothing left.
  assert.equal(await restOutline({ of: "r1", minus: ["r1"] }, { read }), null);
});
