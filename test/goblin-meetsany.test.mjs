// js/goblin/index.js meetsAny: whether a box meets any of many (a lookup's boxes,
// js/map/core/near.js), by a grid: the same answer as checking each.
import { test } from "node:test";
import assert from "node:assert/strict";
import { meetsAny } from "../js/goblin/index.js";

test("meetsAny: the same as checking every box, for small, wide and far boxes", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const box = (size) => { const x = -140 + rand() * 30, y = 45 + rand() * 15, w = size * rand(), h = size * rand(); return [x, y, x + w, y + h]; };
  const boxes = [...Array.from({ length: 2000 }, () => box(0.05)), ...Array.from({ length: 5 }, () => box(8))];
  const test = meetsAny(boxes);
  const each = (b) => boxes.some((x) => x[0] <= b[2] && x[2] >= b[0] && x[1] <= b[3] && x[3] >= b[1]);
  let hits = 0;
  for (const size of [0, 0.01, 0.3, 3, 40]) for (let i = 0; i < 2000; i++) {
    const b = box(size);
    assert.equal(test(b), each(b), JSON.stringify(b));
    if (each(b)) hits++;
  }
  assert.ok(hits > 500 && hits < 9500, `${hits}: some of each`);
  // A point on a box's edge; a few boxes (checked one by one).
  assert.ok(meetsAny([[0, 0, 1, 1]])([1, 1, 1, 1]));
  assert.ok(!meetsAny([[0, 0, 1, 1]])([1.01, 0, 2, 1]));
});
