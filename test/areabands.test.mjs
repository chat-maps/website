// SPDX-License-Identifier: AGPL-3.0-only
// inArea's bands (js/shared/area.js areaIndex): fewer for an outline of few points (#959),
// its answers those of a plain ray cast over every edge, whatever the outline's size.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inArea } from "../js/shared/area.js";

let seed = 5;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const plain = ([x, y], rings) => {
  let inside = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

test("inArea answers as a plain ray cast does, for outlines of 3 to 600 points", () => {
  for (const points of [3, 4, 5, 8, 20, 100, 255, 256, 600]) {
    for (let k = 0; k < 20; k++) {
      const ring = (size) => { const r = Array.from({ length: points }, (_, i) => { const a = (i / points) * 2 * Math.PI, d = size * (0.4 + rnd() * 0.6); return [d * Math.cos(a), d * Math.sin(a)]; }); return [...r, r[0]]; };
      const rings = [ring(1), ring(0.3)], area = [{ type: "Polygon", coordinates: rings }];
      for (let i = 0; i < 50; i++) {
        // (Some level with a corner, where the bands meet.)
        const p = [rnd() * 2.2 - 1.1, i % 3 ? rnd() * 2.2 - 1.1 : rings[0][i % points][1]];
        assert.equal(inArea(p, area), plain(p, rings), `${points} points: ${p}`);
      }
    }
  }
});
