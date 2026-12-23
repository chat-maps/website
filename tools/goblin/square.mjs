// SPDX-License-Identifier: AGPL-3.0-only
// A building's ring as a "square" one (js/goblin/codec.js, version 5): every corner
// a right angle, its walls in 0.5 m steps, its first corner on the 1e-6° grid (version 9;
// on the 1e-5° one, a small ring is ~0.5 m off: issue #330). Fitted
// to the GOB's ring as it is (before any simplifying), and kept only if no point of
// either outline is over 1 m from the other's (hausdorff). Most buildings are square:
// so kept, they're ~0.5 m from their outline where simplified (~5 m) and on the ~2 m
// grid they were ~1.5 m.
//   fitRing(ring, limit = 1 m) -> { sq: [angle, ...numbers], ring (squareRing's), err (m) } | null
// (tools/goblin-rs/src/square.rs did the same, to the bit, until version 11: it now fits
// in 0.1 m steps, to 0.3 m, and mostly-square rings too. This is version 9's, for tests.)

import { squareCorners, METRES } from "../../js/goblin/codec.js";

// Its walls in 0.5 m steps, its first corner to 1e-6° (codec version 9's: goblin-rs
// square.rs fits version 11's, in 0.1 m steps from a corner in eighths of a cell).
export const STEP = 0.5, FINE = 1e6;
export const squareRing = (x0, y0, angle, d, unit = 1e5) => squareCorners([x0 / unit, y0 / unit], angle, d, STEP);

export const LIMIT = 1; // m
const SAMPLE = 0.1; // m between the points tried along an edge (so at most 5 cm under)

// The Hausdorff distance between two closed rings' outlines (in metres, [x, y]):
// each one's points to the other's nearest edge, both ways, the farthest. Exact at
// the corners; between them, a point every SAMPLE m. Past `limit`, Infinity.
export function hausdorff(a, b, limit = Infinity) {
  const d = Math.max(directed(a, b, limit), directed(b, a, limit));
  return d > limit ? Infinity : d;
}
// The farthest of a's points from b's outline (squared, then its root).
function directed(a, b, limit) {
  const lim2 = limit * limit;
  let worst = 0, near = 0;
  const nb = b.length - 1;
  // The nearest edge of b, or (as soon as one is) any as near as the worst so far.
  const at = (x, y) => {
    let best = Infinity;
    const start = near; // (every edge once, from the last one nearest)
    for (let n = 0; n < nb; n++) {
      const j = (start + n) % nb;
      const [ax, ay] = b[j], dx = b[j + 1][0] - ax, dy = b[j + 1][1] - ay, L2 = dx * dx + dy * dy;
      let t = L2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const ex = ax + t * dx - x, ey = ay + t * dy - y, d2 = ex * ex + ey * ey;
      if (d2 < best) { best = d2; near = j; if (best <= worst) return; }
    }
    worst = best;
  };
  for (let i = 0; i + 1 < a.length; i++) {
    const [x0, y0] = a[i], dx = a[i + 1][0] - x0, dy = a[i + 1][1] - y0;
    const steps = Math.ceil(Math.sqrt(dx * dx + dy * dy) / SAMPLE);
    for (let s = 0; s < steps; s++) { at(x0 + (dx * s) / steps, y0 + (dy * s) / steps); if (worst > lim2) return Infinity; }
  }
  return Math.sqrt(worst);
}

// A closed ring ([lon, lat], first point again last) as a square one, or null.
export function fitRing(ring, limit = LIMIT) {
  const n = ring.length - 1;
  if (n < 4) return null;
  // In metres, from its first point.
  const [lon0, lat0] = ring[0], kx = METRES * Math.cos(lat0 * Math.PI / 180);
  const m = ring.map(([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * METRES]);
  // Its angle: the mean of its edges' at four times (a right angle is a whole turn), by length.
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const dx = m[i + 1][0] - m[i][0], dy = m[i + 1][1] - m[i][1], L2 = dx * dx + dy * dy;
    if (L2 === 0) continue;
    const c2 = dx * dx - dy * dy, s2 = 2 * dx * dy, L3 = L2 * Math.sqrt(L2);
    sx += (c2 * c2 - s2 * s2) / L3; sy += (2 * c2 * s2) / L3;
  }
  const angle = (((Math.round(Math.atan2(sy, sx) / 4 * 180 / Math.PI)) % 90) + 90) % 90;
  // Turned back by it, each edge along ("H") or across ("V"); runs of either, cyclically.
  const t = (angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const r = m.map(([x, y]) => [x * c + y * s, y * c - x * s]);
  const edges = [];
  for (let i = 0; i < n; i++) {
    const dx = r[i + 1][0] - r[i][0], dy = r[i + 1][1] - r[i][1];
    if (dx === 0 && dy === 0) continue;
    edges.push({ h: Math.abs(dx) >= Math.abs(dy), i, L: Math.sqrt(dx * dx + dy * dy) });
  }
  if (edges.length < 4) return null;
  let start = edges.findIndex((e, j) => e.h !== edges[(j + edges.length - 1) % edges.length].h);
  if (start < 0) return null;
  const runs = [];
  for (let j = 0; j < edges.length; j++) {
    const e = edges[(start + j) % edges.length];
    if (!runs.length || runs[runs.length - 1].h !== e.h) runs.push({ h: e.h, w: 0, sum: 0 });
    // Its line: where its edges' middles are, by length.
    const run = runs[runs.length - 1], a = r[e.i], b = r[e.i + 1];
    run.w += e.L; run.sum += e.L * (e.h ? (a[1] + b[1]) / 2 : (a[0] + b[0]) / 2);
  }
  const k = runs.length;
  if (k < 4 || k % 2) return null;
  if (!runs[0].h) runs.push(runs.shift()); // (an H first)
  const pos = runs.map((run) => run.sum / run.w);
  // In steps from each side's first; the numbers: each from the last of its side.
  const steps = pos.map((p, j) => Math.round((p - pos[j % 2]) / STEP));
  const sq = [angle];
  for (let j = 2; j < k; j++) { const d = steps[j] - steps[j - 2]; if (d === 0) return null; sq.push(d); }
  if (steps[k - 2] === 0 || steps[k - 1] === 0) return null; // (a wall of no length)
  // The first corner on the grid, and the rest from it.
  const X = pos[1], Y = pos[0];
  const x0 = Math.round((lon0 + (X * c - Y * s) / kx) * FINE), y0 = Math.round((lat0 + (X * s + Y * c) / METRES) * FINE);
  const out = squareRing(x0, y0, angle, sq.slice(1), FINE);
  const err = hausdorff(m, out.map(([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * METRES]), limit);
  return err <= limit ? { sq, ring: out, err } : null;
}
