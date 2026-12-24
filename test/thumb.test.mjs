// Tests for a map's picture in the maps list (js/map/core/thumb.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { thumbProjector, drawThumb } from "../js/map/core/thumb.js";

test("map picture: the box fills the picture's shape, centred, with a margin", () => {
  // A tall box in a wide picture: as tall as the picture less the margin, centred across.
  const P = thumbProjector([-80.6, 43.4, -80.4, 43.6], 160, 100);
  const [x0, y0] = P([-80.6, 43.6]), [x1, y1] = P([-80.4, 43.4]);
  assert.ok(Math.abs((y1 - y0) - 100 / 1.12) < 0.5, `${y1 - y0}`);
  assert.ok(Math.abs((x0 + x1) / 2 - 80) < 0.01 && Math.abs((y0 + y1) / 2 - 50) < 0.01);
  // (In Mercator a degree across is shorter than one up, here by about cos 43.5°.)
  assert.ok(Math.abs((x1 - x0) - (y1 - y0) * Math.cos((43.5 * Math.PI) / 180)) < 2, `${x1 - x0}`);
});

// A 2D context that keeps what was drawn, in what colour.
function recorder() {
  const drawn = [];
  const ctx = { globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1 };
  for (const m of ["beginPath", "moveTo", "lineTo", "closePath", "arc", "fillRect"]) ctx[m] = () => {};
  ctx.fill = () => drawn.push(["fill", ctx.fillStyle]);
  ctx.stroke = () => drawn.push(["stroke", ctx.strokeStyle]);
  return { ctx, drawn };
}

test("map picture: each layer in its colour, hidden layers and parts outside the area not drawn", () => {
  const { ctx, drawn } = recorder();
  const fc = (...features) => ({ type: "FeatureCollection", features });
  const line = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[-80.5, 43.45], [-80.45, 43.5]] } };
  const outside = { ...line, properties: { _outside: true } };
  const park = { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[-80.5, 43.45], [-80.49, 43.45], [-80.49, 43.46], [-80.5, 43.45]]] } };
  const dot = { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [-80.5, 43.5] } };
  drawThumb(ctx, {
    bounds: [-80.6, 43.4, -80.4, 43.6], width: 320, height: 200,
    area: [{ type: "Polygon", coordinates: [[[-80.6, 43.4], [-80.4, 43.4], [-80.4, 43.6], [-80.6, 43.4]]] }], // (each place's)
    layers: [
      { geojson: fc(line, outside), style: { color: "#2563eb" } },
      { geojson: fc(park), style: { color: "#16a34a", fill: true } },
      { geojson: fc(dot), style: { color: "#dc2626", visible: false } },
      { geojson: fc(dot), style: { color: "#9333ea" } },
    ],
    pins: [{ lng: -80.5, lat: 43.5 }],
  });
  assert.deepEqual(drawn, [
    ["fill", "#ffffff"], ["stroke", "#b9b8b3"], // the area
    ["stroke", "#2563eb"], // the line inside it only
    ["fill", "#16a34a"], ["stroke", "#16a34a"],
    ["fill", "#9333ea"],
    ["fill", "#e11d48"], ["stroke", "#fff"], // the pin
  ]);
});

test("map picture: corners too close to see are left out, not the shape", () => {
  const drawnOf = (geometry) => {
    const at = [];
    const { ctx } = recorder();
    ctx.moveTo = (x, y) => at.push([x, y]);
    ctx.lineTo = (x, y) => at.push([x, y]);
    drawThumb(ctx, { bounds: [-80.6, 43.4, -80.4, 43.6], width: 320, height: 200, layers: [{ geojson: { features: [{ properties: {}, geometry }] }, style: { color: "#16a34a" } }] });
    return at;
  };
  const P = thumbProjector([-80.6, 43.4, -80.4, 43.6], 320, 200);
  const circle = (r) => Array.from({ length: 5001 }, (_, i) => [-80.5 + r * Math.cos((i * Math.PI) / 2500), 43.5 + r * Math.sin((i * Math.PI) / 2500)]);
  // A big one: far fewer corners, none further than a pixel from the next.
  const big = drawnOf({ type: "Polygon", coordinates: [circle(0.05)] });
  assert.ok(big.length < 700 && big.length > 100, `${big.length}`);
  for (let i = 1; i < big.length; i++) assert.ok(Math.hypot(big[i][0] - big[i - 1][0], big[i][1] - big[i - 1][1]) < 1.2);
  // One smaller than a pixel: a speck.
  assert.equal(drawnOf({ type: "Polygon", coordinates: [circle(1e-5)] }).length, 2);
  // A line reaches its end.
  const end = [-80.45, 43.5];
  assert.deepEqual(drawnOf({ type: "LineString", coordinates: [[-80.5, 43.5], [-80.450001, 43.5], end] }).at(-1), P(end));
});
