// SPDX-License-Identifier: AGPL-3.0-only
// A big result's points on the SQL page's map (sql.js, #1014): too many to tell apart as
// circles when zoomed out (the United States' 54,000 cafés, one blob), so drawn as their
// density there (a heatmap, or, for a result with its own colours, small dots), the circles
// from denseZoom on. Where that is: the zoom at which a typical point's tile (the median
// point's, its 256 px) holds at most PER_TILE of them: four times as many 6 px circles as
// fit in it apart (800 kept Waterloo's addresses a heatmap a zoom too long). So a
// country's cafés turn to circles at a city's zoom, a city's addresses near a street's,
// and a few thousand spread out never are density at all.

export const PER_TILE = 1600;
export const MIN_POINTS = 2000; // (fewer: circles at every zoom)
const MAX_ZOOM = 16;

/** points: [lon, lat]s -> the zoom from which they're circles, or null if they're circles
 *  at every zoom (few, or spread out). */
export function denseZoom(points, options) {
  return dense(points.map((p) => [p, Infinity]), options);
}

/** The same of points and of the dots of shapes too small to see (tiny.js: each a circle up to
 *  its _z, then its shape). At each zoom, what's a circle there: the points, and the dots still
 *  too small to see. */
export function denseZoomOf(points, dots, options) {
  return dense([...points.map((p) => [p, Infinity]), ...dots.map((d) => [d.geometry.coordinates, d.properties._z])], options);
}

// ([lon, lat], the zoom it's a circle up to)s -> the zoom from which none are too many: one past
// the last at which those that are circles there are dense, the median one's tile holding more
// than perTile (and there being at least min of them, and more than perTile). Null: none is.
function dense(items, { perTile = PER_TILE, min = MIN_POINTS } = {}) {
  if (items.length < min || items.length <= perTile) return null;
  if (items.length >= 2 ** 21) return MAX_ZOOM; // (More than it can sort by its place: as many as that are dense.)
  // (Each point's tile at MAX_ZOOM, its x's and y's bits interleaved, Z-order: sorted, the
  // points of a tile at any zoom are a run, its key's top 2z bits. 232,502 points: ~100 ms.)
  const n = 2 ** MAX_ZOOM, count = items.length;
  const keys = new Uint32Array(count);
  const spread = (v) => { v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555; };
  items.forEach(([[lon, lat]], i) => {
    const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
    const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
    const y = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)));
    keys[i] = (spread(x) | (spread(y) << 1)) >>> 0;
  });
  // (Past the last dot's zoom, the same ones at every zoom: fewer a tile further in, so the
  // first that isn't dense is the last to look at.)
  let still = -1;
  for (const t of items) if (Number.isFinite(t[1]) && t[1] > still) still = t[1];
  // (By key, with each one's zoom, if any has one: key and place in one number, sorted as
  // numbers are.)
  let sorted = keys, upTo = null;
  if (still < 0) keys.sort();
  else {
    const packed = Float64Array.from(keys, (k, i) => k * 2 ** 21 + i).sort();
    [sorted, upTo] = [new Uint32Array(count), new Float64Array(count)];
    packed.forEach((v, j) => { const i = v % 2 ** 21; sorted[j] = keys[i]; upTo[j] = items[i][1]; });
  }
  let last = -1;
  for (let z = 0; z < MAX_ZOOM; z++) {
    const shift = 2 * (MAX_ZOOM - z);
    // (Its tiles' counts of those that are circles at z, from the runs.)
    const runs = [];
    let run = 0, prev = -1, here = 0;
    for (let i = 0; i < count; i++) {
      if (upTo && !(upTo[i] > z)) continue;
      here++;
      const t = shift >= 32 ? 0 : sorted[i] >>> shift; // (>>> 32 is >>> 0: zoom 0's one tile.)
      if (run && t === prev) run++;
      else { if (run) runs.push(run); run = 1; prev = t; }
    }
    if (run) runs.push(run);
    if (here < min || here <= perTile) { if (z > still) break; continue; }
    // (The median point's tile's count: the tiles, fewest first, till half the points.)
    runs.sort((a, b) => a - b);
    let seen = 0, median = 0;
    for (const r of runs) { seen += r; if (seen * 2 > here) { median = r; break; } }
    if (median > perTile) last = z;
    else if (z > still) break;
  }
  return last < 0 ? null : last + 1;
}
