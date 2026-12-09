import { test } from "node:test";
import assert from "node:assert/strict";
import { throughPlugins, SKI_RUNS } from "./plugins.helper.mjs";
import { joinPieces } from "../js/core/joined.js";
import { summarize } from "../js/core/featureinfo.js";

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
