import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeTerrarium, createSampler, samplePoints, climbAndDescent, profile, profileSVG, MAX_LENGTH } from "../js/map/core/elevation.js";

test("terrarium pixels decode to metres", () => {
  // 1520.5 m: 1520.5 + 32768 = 34288.5 = 133×256 + 240 + 128/256
  assert.deepEqual([...decodeTerrarium(new Uint8ClampedArray([133, 240, 128, 255, 128, 0, 0, 255]))], [1520.5, 0]);
});

// Ground falling steadily eastwards (the same at every zoom), in tiles to
// zoom `finest`; finer ones are missing (404), as where a country has no fine data.
const tilesUpTo = (finest, seen = []) => async (z, x, y) => {
  seen.push(z);
  if (z > finest) return null;
  return Float32Array.from({ length: 512 * 512 }, (_, i) => 3000 - ((x * 512 + (i % 512)) / (512 * 2 ** z)) * 1e7);
};

test("a missing fine tile falls back to a coarser one", async () => {
  const seen = [];
  const s = createSampler(tilesUpTo(13, seen));
  const h = await s.heightAt([6.82, 46.245], 15);
  assert.ok(Number.isFinite(h));
  assert.deepEqual(seen.slice(0, 3), [15, 14, 13]);
});

test("a coarse zoom (a county's relief, zoom 9) reads its own tile", async () => {
  const seen = [];
  const h = await createSampler(tilesUpTo(13, seen)).heightAt([-83.44, 41.69], 9);
  assert.ok(Number.isFinite(h));
  assert.deepEqual(seen, [9]);
});

test("points every step along a line, with both ends", () => {
  const pts = samplePoints([[0, 0], [0, 0.001]], 50); // ~111 m
  assert.deepEqual(pts.map((p) => Math.round(p.d)), [0, 50, 100, 111]);
});

test("climb and descent ignore wobbles under the noise", () => {
  assert.deepEqual(climbAndDescent([100, 101, 100, 102, 110, 105, 90]), { climb: 10, descent: 20 });
});

test("a profile along a line: start, end, drop; too long isn't measured", async () => {
  const s = createSampler(tilesUpTo(15));
  const pr = await profile([[6.82, 46.245], [6.83, 46.245]], s); // eastwards: downhill in these tiles
  assert.ok(pr.start > pr.end && pr.descent > 0 && pr.climb === 0);
  assert.ok(Math.abs(pr.length - 769) < 5);
  assert.equal(pr.h.length, pr.d.length);
  assert.equal(await profile([[0, 0], [0, (MAX_LENGTH + 1000) / 111195]], s), null);
  const svg = profileSVG(pr, { color: "#dc2626" });
  assert.match(svg, /^<svg class="fi-profile"/);
  assert.match(svg, /stroke="#dc2626"/);
});
