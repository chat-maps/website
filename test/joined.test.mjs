import { test } from "node:test";
import assert from "node:assert/strict";
import { throughPlugins, SKI_RUNS } from "./plugins.helper.mjs";
import { joinPieces } from "../js/shared/joined.js";
import { summarize } from "../js/map/core/featureinfo.js";

const way = (id, props, ...coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, ...props }, geometry: { type: "LineString", coordinates: coords } });

test("same-named pieces that meet share a point are joined; others aren't", async () => {
  const fc = { type: "FeatureCollection", features: [
    way(1, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [0, 0], [1, 0]),
    way(2, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [1, 0], [2, 0]),
    way(3, { name: "L'Aity", "piste:difficulty": "intermediate" }, [2, 0], [3, 1]), // name or piste:name alike
    way(4, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [9, 9], [10, 10]), // same name, elsewhere
    way(5, { "piste:name": "L'Aity", "piste:difficulty": "easy" }, [3, 1], [4, 1]), // another run, same name
    way(6, { name: "King Street" }, [0, 5], [1, 5]),
    way(7, {}, [1, 5], [2, 5]), // unnamed
  ] };
  await throughPlugins(fc.features, SKI_RUNS);
  joinPieces(fc);
  const g = fc.features.map((f) => f.properties._joined);
  assert.ok(g[0] && g[0] === g[1] && g[1] === g[2]);
  assert.equal(fc.features[0].properties._pieces, 3);
  assert.deepEqual(g.slice(3), [undefined, undefined, undefined, undefined]);
});

test("a way cut at the area's outline stays one with its neighbours", () => {
  const inside = way(1, { name: "Trail" }, [0, 0], [1, 0]);
  const outside = { ...inside, properties: { ...inside.properties, _outside: true }, geometry: { type: "MultiLineString", coordinates: [[[1, 0], [5, 0]]] } };
  const next = way(2, { name: "Trail" }, [5, 0], [6, 0]);
  joinPieces({ features: [inside, outside, next] });
  assert.ok(inside.properties._joined && inside.properties._joined === outside.properties._joined && next.properties._joined === inside.properties._joined);
  assert.equal(inside.properties._pieces, 2);
});

const rel = (id, props, ...lines) => ({ type: "Feature", properties: { "@type": "relation", "@id": id, type: "route", ...props }, geometry: { type: "MultiLineString", coordinates: lines } });

test("pieces join the same-named route relation they lie on (a ski run's); relations don't join each other", async () => {
  // L'Aity, Châtel: a relation (no difficulty) holding the run, and pieces tagged on their own.
  const run = rel(5636155, { route: "ski", name: "L'Aity", "piste:type": "downhill" }, [[0, 0], [1, 0], [2, 0]], [[2, 0], [3, 0]]);
  const piece = way(1, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [1, 0], [2, 0]);
  const other = way(2, { "piste:name": "Other", "piste:difficulty": "intermediate" }, [2, 0], [3, 0]);
  const north = rel(10, { route: "bus", name: "7 King" }, [[0, 5], [1, 5]]);
  const south = rel(11, { route: "bus", name: "7 King" }, [[1, 5], [0, 5]]);
  await throughPlugins([run, piece, other, north, south], SKI_RUNS);
  joinPieces({ features: [run, piece, other, north, south] });
  assert.ok(piece.properties._joined && piece.properties._joined === run.properties._joined);
  assert.equal(other.properties._joined, undefined);
  assert.equal(north.properties._joined, undefined);
  assert.equal(south.properties._joined, undefined);
});

test("the popup says a piece is one of several", () => {
  const s = summarize({ "@type": "way", "@id": 1, name: "L'Aity", _pieces: 4 });
  assert.equal(s.rows[0][0], "pieces");
  assert.match(s.rows[0][1], /^4 /);
  assert.equal(summarize({ name: "x" }).rows.length, 0);
});

test("a stretch shared by runs, a way of its own without a name, joins each run's pieces (La Combe, Châtel)", async () => {
  const a = way(24898724, { "piste:name": "La Combe", "piste:difficulty": "intermediate" }, [0, 0], [1, 0]);
  const shared = way(1173806308, { "piste:difficulty": "intermediate" }, [1, 0], [2, 0]);
  const b = way(49802654, { "piste:name": "La Combe", "piste:difficulty": "intermediate" }, [2, 0], [3, 0]);
  const other = way(5, { "piste:name": "Le Linga", "piste:difficulty": "intermediate" }, [0, 1], [1, 0]);
  const other2 = way(6, { "piste:name": "Le Linga", "piste:difficulty": "intermediate" }, [2, 0], [3, 1]);
  const spur = way(7, { "piste:difficulty": "easy" }, [3, 0], [9, 9]); // touches La Combe at one end only
  const easy = way(8, { "piste:name": "La Combe", "piste:difficulty": "easy" }, [9, 9], [10, 10]);
  await throughPlugins([a, shared, b, other, other2, spur, easy], SKI_RUNS);
  joinPieces({ features: [a, shared, b, other, other2, spur, easy] });
  const groups = (f) => (f.properties._joined || "").trim().split(" ").filter(Boolean);
  assert.equal(groups(a).length, 1);
  assert.deepEqual(groups(b), groups(a));
  assert.equal(groups(shared).length, 2); // in La Combe and in Le Linga
  assert.ok(groups(shared).includes(groups(a)[0]) && groups(shared).includes(groups(other)[0]));
  assert.deepEqual(groups(spur), []);
  assert.deepEqual(groups(easy), []);
  assert.equal(a.properties._pieces, 3);
});

test("pieces of one route (@route) are one though they don't touch (the Iron Horse Trail's gaps)", () => {
  // Relation 9483390's named ways, apart where an unnamed bridge or crossing (not on the layer) is.
  const a = way(1, { name: "Iron Horse Trail", "@route": "9483390" }, [0, 0], [1, 0]);
  const b = way(2, { name: "Iron Horse Trail", "@route": "9483390" }, [1.001, 0], [2, 0]);
  const c = way(3, { name: "Iron Horse Trail" }, [2, 0], [3, 0]); // not a member, but meets b
  const d = way(4, { name: "Iron Horse Trail" }, [9, 9], [10, 9]); // not a member, elsewhere
  // A way in two routes of its name (Hamilton-Brantford Rail Trail: bicycle and hiking) joins both's.
  const e = way(5, { name: "Rail Trail", "@route": "3656338;13871788" }, [0, 5], [1, 5]);
  const f = way(6, { name: "Rail Trail", "@route": "3656338" }, [3, 5], [4, 5]);
  const g = way(7, { name: "Rail Trail", "@route": "13871788" }, [6, 5], [7, 5]);
  const h = way(8, { name: "Other Trail", "@route": "13871788" }, [8, 5], [9, 5]); // (not its name)
  joinPieces({ features: [a, b, c, d, e, f, g, h] });
  const j = (x) => x.properties._joined;
  assert.ok(j(a) && j(a) === j(b) && j(b) === j(c));
  assert.equal(a.properties._pieces, 3);
  assert.equal(j(d), undefined);
  assert.ok(j(e) && j(e) === j(f) && j(f) === j(g));
  assert.equal(j(h), undefined);
});

test("a route on the layer joins its pieces by @route too", () => {
  const r = rel(9483390, { name: "Iron Horse Trail", route: "bicycle" }, [[5, 5], [6, 5]]);
  const a = way(1, { name: "Iron Horse Trail", "@route": "9483390" }, [0, 0], [1, 0]);
  joinPieces({ features: [r, a] });
  assert.ok(a.properties._joined && a.properties._joined === r.properties._joined);
});

test("joins worked out where a layer was read (#1145): the same, or worked out again", async () => {
  const { presetJoins, joinsOf } = await import("../js/shared/joined.js");
  const { markSplits, takeSplits, clipToArea, boxPolygon } = await import("../js/shared/area.js");
  const way = (id, name, coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, name }, geometry: { type: "LineString", coordinates: coords } });
  const layer = () => [way(1, "Grand", [[1, 1], [3, 1]]), way(2, "Grand", [[3, 1], [12, 1]]), way(3, "Speed", [[1, 2], [3, 2]]), way(4, null, [[3, 2], [5, 2]]), way(5, "Speed", [[5, 2], [7, 2]])];
  const area = [boxPolygon([0, 0, 10, 10])];
  const clean = (fc) => fc.features.map((f) => [f.properties["@id"], f.properties._outside ?? null, f.properties._joined ?? null, f.properties._pieces ?? null, f.properties._partOf ?? null]);
  const want = clean(joinPieces(clipToArea({ type: "FeatureCollection", features: layer() }, area)));
  // As the worker: split, sent, joined on copies cut as the page will.
  const sent = markSplits(layer(), area);
  const joins = joinsOf(sent.flatMap((f) => (f._split ? clipToArea({ features: [{ ...f, properties: { ...f.properties } }] }, area).features : [{ ...f, properties: { ...f.properties } }])));
  const page = structuredClone(sent);
  takeSplits(page, area);
  const fc = clipToArea({ type: "FeatureCollection", features: page, inArea: true }, area);
  presetJoins(fc, joins);
  assert.deepEqual(clean(joinPieces(fc)), want);
  // A plugin's name for one: joined again here.
  fc.features[2].properties._name = "x"; fc.features[2].properties.name = undefined;
  presetJoins(fc, joins);
  assert.notDeepEqual(clean(joinPieces(fc)), want);
});
