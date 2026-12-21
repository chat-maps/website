// SPDX-License-Identifier: AGPL-3.0-only
// A plain building's outline from the basemap (issue #227): the z14 tiles have every
// building's shape, but not its ID, so the sidecar keeps a point inside it instead,
// and the map finds the tile's polygon under it (js/core/outlines.js).
//   tilePoint(ring) -> { p: [lon, lat], size } or null (keep the shape)
// The point is on tools/goblin/grid.mjs's 2-unit grid (so the grid leaves it be; goblin-rs
// tilepoint.rs, since goblin-13, picks it on the tile grid instead), inside
// the ring and at least MIN_WALL from every wall: the label point's grid point, or the
// nearest of those around it that is. The building has to be inside the z14 tile its
// point is in (one across a tile edge is cut in two there). size: its bigger side
// (metres), rounded up to a power of two, as that power (0: a metre or less).
// tools/goblin-rs/src/tilepoint.rs does the same, number for number.

const Q = 1e5;
const METRES = 111195; // a degree of latitude (js/goblin/codec.js)
export const MIN_WALL = 0.75; // metres
const Z = 14, K = 2 ** Z;
// Grid points tried, in units of 1e-5°, from the label point's.
const AROUND = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, 2], [2, -2], [-2, -2]];

const snap = (v) => 2 * Math.round(Math.round(v * Q) / 2); // whole units, even
const tileX = (lon) => Math.floor(((lon + 180) / 360) * K);
// A tile row's top edge, in degrees; and the row a latitude is in (its top edge in it).
// (Only exp and atan, which goblin-rs has to the bit as V8's: tools/goblin-rs/src/jsmath.rs.)
const edge = (y) => { const v = Math.PI * (1 - (2 * y) / K); return (Math.atan((Math.exp(v) - Math.exp(-v)) / 2) * 180) / Math.PI; };
function tileY(lat) {
  let y = Math.floor(((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * K);
  while (y > 0 && lat > edge(y)) y--;
  while (y < K - 1 && lat <= edge(y + 1)) y++;
  return y;
}

function inside([x, y], ring) {
  let c = false;
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
    if ((y1 > y) !== (y2 > y) && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) c = !c;
  }
  return c;
}

// The nearest wall, in metres (flat, at the point's latitude).
function wall([x, y], ring) {
  const kx = METRES * Math.cos((y * Math.PI) / 180);
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const ax = (ring[i - 1][0] - x) * kx, ay = (ring[i - 1][1] - y) * METRES;
    const bx = (ring[i][0] - x) * kx, by = (ring[i][1] - y) * METRES;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l)) : 0;
    const px = ax + t * dx, py = ay + t * dy, d = px * px + py * py;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// label: the building's label point (goblin-rs labelPoint); ring: its outline.
export function tilePoint(ring, label) {
  if (ring.length < 4) return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of ring) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const X = snap(label[0]), Y = snap(label[1]);
  for (const [dx, dy] of AROUND) {
    const p = [(X + dx) / Q, (Y + dy) / Q];
    if (!inside(p, ring) || wall(p, ring) < MIN_WALL) continue;
    const tx = tileX(p[0]), ty = tileY(p[1]);
    if (tileX(w) !== tx || tileX(e) !== tx || tileY(n) !== ty || tileY(s) !== ty) return null;
    const side = Math.max((e - w) * METRES * Math.cos((p[1] * Math.PI) / 180), (n - s) * METRES);
    let size = 0;
    for (let m = 1; m < side; m *= 2) size++;
    return { p, size };
  }
  return null;
}
