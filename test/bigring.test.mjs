// Huge rings (a Great Lake's shore has 100k+ points) must not overflow the
// stack: "add lake" in Kitchener failed with "Maximum call stack size exceeded".
import { test } from "node:test";
import assert from "node:assert/strict";
import { featureInArea } from "../js/map/core/area.js";
import { polygonLabelPoint } from "../js/map/core/labels.js";
import { scatter } from "../js/map/core/scatter.js";

const circle = (cx, cy, r, n) => {
  const ring = [];
  for (let i = 0; i < n; i++) ring.push([cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
  ring.push(ring[0]);
  return ring;
};
const lake = { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [circle(-80.5, 43.45, 0.5, 300000)] } };

test("a 300k-point polygon can be tested against an area", () => {
  const area = [{ type: "Polygon", coordinates: [circle(-80.5, 43.45, 0.1, 300000)] }];
  assert.equal(featureInArea(lake, area), true);
});

test("a 300k-point polygon gets a label point and scattered points", () => {
  const [x, y] = polygonLabelPoint(lake.geometry.coordinates, { precision: 0.05 });
  assert.ok(Math.abs(x + 80.5) < 0.2 && Math.abs(y - 43.45) < 0.2);
  assert.ok(scatter(lake.geometry, { spacing: 5000, max: 5 }).length > 0);
});
