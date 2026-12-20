// The SQL page's hexbin(geom, metres) (js/sql/geometry.js, #632).
import test from "node:test";
import assert from "node:assert/strict";
import { hexbin, area } from "../js/sql/geometry.js";

test("hexbin: points near each other share a hexagon, its text the same; far ones don't", () => {
  const a = hexbin([-80.5, 43.45], 500), b = hexbin([-80.5005, 43.4502], 500), c = hexbin([-80.49, 43.45], 500);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.notEqual(JSON.stringify(a), JSON.stringify(c));
  assert.equal(a.type, "Polygon");
  assert.equal(a.coordinates[0].length, 7);
});

test("hexbin: about metres across (a hexagon's area, √3/2 of its width squared), and the point inside", () => {
  for (const [lon, lat] of [[-80.5, 43.45], [2.35, 48.85], [151.2, -33.87], [0, 0]]) {
    const h = hexbin([lon, lat], 1000), m2 = area(h);
    assert.ok(Math.abs(m2 / ((Math.sqrt(3) / 2) * 1e6) - 1) < 0.02, `${lon},${lat}: ${m2}`);
    const xs = h.coordinates[0].map((c) => c[0]), ys = h.coordinates[0].map((c) => c[1]);
    assert.ok(lon >= Math.min(...xs) && lon <= Math.max(...xs) && lat >= Math.min(...ys) && lat <= Math.max(...ys));
  }
  assert.equal(hexbin([0, 0], 0), null);
});
