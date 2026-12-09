// Points spread over an area's shape: for a heatmap of people counted by
// census block (js/plugins/census/), so a big block's people are spread
// over the block rather than piled at its middle; and for dot density maps
// later (#16). Seeded by the area's id: the same area always gets the same
// points, so nothing moves between reloads.

// A small, fast seeded random generator (mulberry32): numbers in [0, 1).
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A string's seed: a 32-bit hash (FNV-1a). */
export function seedOf(s) {
  let h = 0x811c9dc5;
  for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

// Whether [x, y] is inside a polygon's rings (the first the outline, the rest holes): even-odd.
function inRings(x, y, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

const polygonsOf = (g) => (g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : []);

/** Whether [lon, lat] is inside a Polygon or MultiPolygon. */
export function inside([x, y], geometry) {
  return polygonsOf(geometry).some((rings) => inRings(x, y, rings));
}

// Most cells tried in an area's box: a big rural block is sampled coarser.
const MAX_CELLS = 600;

/**
 * Points spread evenly over a polygon's shape: one in each cell of a grid
 * about `spacing` m across (moved at random within its cell), those inside;
 * at most `max` of them (a random pick of those), at least one (`fallback`,
 * else the box's middle, when the shape is too thin for any).
 * @param {object} geometry  a GeoJSON Polygon or MultiPolygon, in lon/lat
 * @param {{spacing?: number, max?: number, seed?: number, fallback?: number[]}} [o]
 * @returns {number[][]}  [lon, lat] points
 */
export function scatter(geometry, { spacing = 120, max = 40, seed = 1, fallback = null } = {}) {
  const polys = polygonsOf(geometry);
  const all = polys.flatMap((rings) => rings[0] || []);
  if (!all.length) return fallback ? [fallback] : [];
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const lat = (minY + maxY) / 2;
  const mx = 111320 * Math.cos((lat * Math.PI) / 180), my = 110570; // m per degree
  const w = (maxX - minX) * mx, h = (maxY - minY) * my;
  // The grid's cell, in m: `spacing`, coarser if the box would need too many.
  const cell = Math.max(spacing, Math.sqrt((w * h) / MAX_CELLS));
  const nx = Math.max(1, Math.ceil(w / cell)), ny = Math.max(1, Math.ceil(h / cell));
  const rand = seeded(seed);
  const pts = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const x = minX + ((i + rand()) * cell) / mx, y = minY + ((j + rand()) * cell) / my;
    if (x <= maxX && y <= maxY && polys.some((rings) => inRings(x, y, rings))) pts.push([round(x), round(y)]);
  }
  // Too many: a random pick (seeded, so the same each time).
  while (pts.length > max) pts.splice(Math.floor(rand() * pts.length), 1);
  if (pts.length) return pts;
  return [fallback || [round((minX + maxX) / 2), round((minY + maxY) / 2)]];
}

/**
 * A point at random inside a polygon (`rand` from seeded()): tried in its
 * box until one falls inside; after `tries`, `fallback` (or the box's middle).
 */
export function randomIn(geometry, rand, fallback = null, tries = 60) {
  const polys = polygonsOf(geometry);
  const all = polys.flatMap((rings) => rings[0] || []);
  if (!all.length) return fallback;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of all) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  for (let i = 0; i < tries; i++) {
    const x = minX + rand() * (maxX - minX), y = minY + rand() * (maxY - minY);
    if (polys.some((rings) => inRings(x, y, rings))) return [round(x), round(y)];
  }
  return fallback || [round((minX + maxX) / 2), round((minY + maxY) / 2)];
}

// Six decimals: about 10 cm, plenty, and smaller to keep.
const round = (v) => Math.round(v * 1e6) / 1e6;
