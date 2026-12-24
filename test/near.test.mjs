import { test } from "node:test";
import assert from "node:assert/strict";
import { boxesAround } from "../js/map/core/near.js";

test("boxesAround: one small box per cluster of points, covering the pad round each", () => {
  // Two lifts' ends at one resort, one far away: two boxes, not one round all.
  const pts = [[-111.58, 40.58], [-111.57, 40.59], [-109.5, 37.2]];
  const boxes = boxesAround(pts, 100);
  assert.equal(boxes.length, 2);
  for (const [x, y] of pts) assert.ok(boxes.some((b) => b[0] < x - 0.0011 && x + 0.0011 < b[2] && b[1] < y - 0.0009 && y + 0.0009 < b[3]));
  assert.ok(boxes.every((b) => b[2] - b[0] < 0.1 && b[3] - b[1] < 0.1));
  // Points that aren't: skipped.
  assert.deepEqual(boxesAround([null, [NaN, 1]], 100), []);
});

test("boxesAround: many clusters merge into bigger cells, up to the most boxes", () => {
  const pts = [];
  for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) pts.push([-114 + i * 0.1, 37 + j * 0.1]);
  const boxes = boxesAround(pts, 100, { max: 24 });
  assert.ok(boxes.length <= 24 && boxes.length > 4);
  for (const [x, y] of pts) assert.ok(boxes.some((b) => b[0] < x && x < b[2] && b[1] < y && y < b[3]));
});

test("boxesAround: hundreds of far-apart clusters stay small boxes, not merged into big ones (#383)", () => {
  // (BC's lifts' ends: 884 of them in 132 cells; 64 boxes at most made them a tenth of BC.)
  const pts = [];
  for (let i = 0; i < 300; i++) pts.push([-130 + (i % 20) * 0.7, 49 + Math.floor(i / 20) * 0.7]);
  const boxes = boxesAround(pts, 220);
  assert.equal(boxes.length, 300);
  assert.ok(boxes.every((b) => b[2] - b[0] < 0.01 && b[3] - b[1] < 0.01));
});
