import { test } from "node:test";
import assert from "node:assert/strict";
import { toCSV, toGeoJSON } from "../js/sqlpage/export.js";

test("toCSV: quotes what needs it, nulls empty", () => {
  assert.equal(toCSV(["a", "b"], [[1, 'say "hi", ok'], [null, "x\ny"]]), 'a,b\r\n1,"say ""hi"", ok"\r\n,"x\ny"\r\n');
});

test("toGeoJSON: shape before geom, tags as an object", () => {
  const g = toGeoJSON(["name", "tags", "geom", "shape"], [["A", '{"k":"v"}', '{"type":"Point","coordinates":[1,2]}', '{"type":"LineString","coordinates":[[0,0],[1,1]]}']]);
  assert.equal(g.features[0].geometry.type, "LineString");
  assert.deepEqual(g.features[0].properties, { name: "A", tags: { k: "v" } });
});

test("toGeoJSON: lon and lat as a point; none: null", () => {
  assert.deepEqual(toGeoJSON(["n", "lon", "lat"], [[1, 3, 4]]).features[0].geometry, { type: "Point", coordinates: [3, 4] });
  assert.equal(toGeoJSON(["n"], [[1]]), null);
});
