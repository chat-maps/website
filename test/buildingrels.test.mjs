import { test } from "node:test";
import assert from "node:assert/strict";
import { buildingOutlines } from "../js/map/core/buildingrels.js";
import { backdropAreas } from "../js/map/core/labels.js";

const sq = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]];
const feat = (type, id, props, geometry) => ({ type: "Feature", properties: { "@type": type, "@id": id, ...props }, geometry });

test("a building relation is its outline, not its parts' lines: the layer's areas keep their borders", () => {
  const mall = feat("way", 1, { shop: "mall", name: "Hillside Centre" }, { type: "Polygon", coordinates: [sq(10, 10, 1)] });
  const rel = feat("relation", 2, { shop: "mall", name: "Gorge Centre", type: "building" }, { type: "MultiLineString", coordinates: [sq(0, 0, 0.2), sq(0, 0, 1), [[0, 0], [1, 1]]] });
  const out = buildingOutlines([mall, rel]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[1].geometry, { type: "Polygon", coordinates: [sq(0, 0, 1)] });
  assert.equal(backdropAreas({ features: out }), false);
  assert.equal(backdropAreas({ features: [mall, rel] }), true); // (what it was)
});

test("a building relation whose outline's way is on the layer too, with its name, is dropped", () => {
  const way = feat("way", 274186759, { shop: "mall", name: "The Bay Centre" }, { type: "Polygon", coordinates: [sq(0, 0, 1)] });
  const rel = feat("relation", 1377791, { shop: "mall", name: "The Bay Centre", type: "building" }, { type: "MultiLineString", coordinates: [sq(0, 0, 1), sq(0.1, 0.1, 0.3)] });
  assert.deepEqual(buildingOutlines([way, rel]), [way]);
});

test("other relations and lines are left alone", () => {
  const route = feat("relation", 3, { type: "route", name: "Galloping Goose" }, { type: "MultiLineString", coordinates: [[[0, 0], [1, 1]]] });
  const fs = [route];
  assert.equal(buildingOutlines(fs), fs);
});
