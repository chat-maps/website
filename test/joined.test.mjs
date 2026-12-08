import { test } from "node:test";
import assert from "node:assert/strict";
import { joinPieces } from "../js/joined.js";
import { summarize } from "../js/featureinfo.js";

const way = (id, props, ...coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id, ...props }, geometry: { type: "LineString", coordinates: coords } });

test("same-named pieces that meet share a point are joined; others aren't", () => {
  const fc = { type: "FeatureCollection", features: [
    way(1, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [0, 0], [1, 0]),
    way(2, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [1, 0], [2, 0]),
    way(3, { name: "L'Aity", "piste:difficulty": "intermediate" }, [2, 0], [3, 1]), // name or piste:name alike
    way(4, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [9, 9], [10, 10]), // same name, elsewhere
    way(5, { "piste:name": "L'Aity", "piste:difficulty": "easy" }, [3, 1], [4, 1]), // another run, same name
    way(6, { name: "King Street" }, [0, 5], [1, 5]),
    way(7, {}, [1, 5], [2, 5]), // unnamed
  ] };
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

test("pieces join the same-named route relation they lie on (a ski run's); relations don't join each other", () => {
  // L'Aity, Châtel: a relation (no difficulty) holding the run, and pieces tagged on their own.
  const run = rel(5636155, { route: "ski", name: "L'Aity", "piste:type": "downhill" }, [[0, 0], [1, 0], [2, 0]], [[2, 0], [3, 0]]);
  const piece = way(1, { "piste:name": "L'Aity", "piste:difficulty": "intermediate" }, [1, 0], [2, 0]);
  const other = way(2, { "piste:name": "Other", "piste:difficulty": "intermediate" }, [2, 0], [3, 0]);
  const north = rel(10, { route: "bus", name: "7 King" }, [[0, 5], [1, 5]]);
  const south = rel(11, { route: "bus", name: "7 King" }, [[1, 5], [0, 5]]);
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
