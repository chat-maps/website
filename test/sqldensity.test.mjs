// The SQL page's big results as density when zoomed out (js/sqlpage/density.js, #1014):
// the zoom they turn to circles at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { denseZoom, denseZoomOf, PER_TILE } from "../js/sqlpage/density.js";

// (n points spread over a box, as a grid: west, south, east, north.)
const grid = (n, [w, s, e, nn]) => {
  const side = Math.ceil(Math.sqrt(n)), out = [];
  for (let i = 0; i < n; i++) out.push([w + ((i % side) + 0.5) * ((e - w) / side), s + (Math.floor(i / side) + 0.5) * ((nn - s) / side)]);
  return out;
};

test("denseZoom: few points, or spread out, are circles at every zoom", () => {
  assert.equal(denseZoom(grid(1500, [-80.6, 43.4, -80.4, 43.5])), null);
  // (3,000 over the world: under PER_TILE a tile at zoom 1, so none at zoom 0 is dense.)
  assert.equal(denseZoom(grid(3000, [-170, -60, 170, 70]), { perTile: 3000 }), null);
});

test("denseZoom: a country's points turn to circles further in than a city's", () => {
  const country = denseZoom(grid(54000, [-124, 25, -67, 49]));
  const city = denseZoom(grid(54000, [-80.6, 43.4, -80.4, 43.5]));
  assert.ok(country >= 3 && country <= 8, `country: ${country}`);
  assert.ok(city > country + 3 && city <= 16, `city: ${city}`);
  // (At that zoom, the median point's tile holds at most PER_TILE; a zoom out, more.)
  const dense = grid(54000, [-124, 25, -67, 49]);
  assert.equal(denseZoom(dense, { perTile: PER_TILE * 4 }), country - 1);
});

test("denseZoom: a few dense places among many sparse points go by the typical point", () => {
  // (10,000 in one town and 2,000 spread over a country: the town's.)
  const pts = [...grid(10000, [-80.6, 43.4, -80.5, 43.45]), ...grid(2000, [-124, 25, -67, 49])];
  assert.ok(denseZoom(pts) >= 11, String(denseZoom(pts)));
});

test("denseZoomOf: shapes drawn as dots count as points, but not those seen as shapes by then", () => {
  const box = [-124, 25, -67, 49], pts = grid(54000, box);
  const dots = (z) => pts.map((coordinates) => ({ type: "Feature", properties: { _z: z }, geometry: { type: "Point", coordinates } }));
  assert.equal(denseZoomOf(pts, []), denseZoom(pts));
  assert.equal(denseZoomOf([], dots(15)), denseZoom(pts), "buildings");
  // (Big areas: shapes from zoom 2, and so many circles in a tile only below it.)
  assert.equal(denseZoomOf([], dots(2)), 2, "big areas");
  assert.equal(denseZoomOf([], dots(0)), null, "shapes at every zoom");
  assert.equal(denseZoomOf(grid(1000, box), dots(15).slice(0, 500)), null, "few");
});

// A city's buildings (Kitchener's 47,924): dots till about zoom 14, when most are shapes. At every
// zoom out from there they're dots, and dense: not circles at every zoom because they'd be spread
// out enough only by zoom 15, when they're shapes.
test("denseZoomOf: a city's buildings, each a dot till it's a shape, are density where they're dots and crowded", () => {
  const box = [-80.55, 43.38, -80.4, 43.5], pts = grid(48000, box);
  const dots = pts.map((coordinates, i) => ({ type: "Feature", properties: { _z: 13.8 + (i % 8) / 10 }, geometry: { type: "Point", coordinates } }));
  const z = denseZoomOf([], dots);
  assert.ok(z >= 13 && z <= 14.5, String(z));
  // (The points' own rule: the same as before, with no dots.)
  assert.equal(denseZoomOf(pts, []), denseZoom(pts));
});
