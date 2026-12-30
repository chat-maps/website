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
export function denseZoom(points, { perTile = PER_TILE, min = MIN_POINTS } = {}) {
  const count = points.length;
  if (count < min || count <= perTile) return null;
  // (Each point's tile at MAX_ZOOM, its x's and y's bits interleaved, Z-order: sorted, the
  // points of a tile at any zoom are a run, its key's top 2z bits. 232,502 points: ~40 ms.)
  const n = 2 ** MAX_ZOOM;
  const keys = new Uint32Array(count);
  const spread = (v) => { v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555; };
  points.forEach(([lon, lat], i) => {
    const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
    const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
    const y = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)));
    keys[i] = (spread(x) | (spread(y) << 1)) >>> 0;
  });
  keys.sort();
  for (let z = 1; z <= MAX_ZOOM; z++) {
    const shift = 2 * (MAX_ZOOM - z);
    // (Its tiles' counts, from the runs.)
    const runs = [];
    let run = 1;
    for (let i = 1; i < count; i++) {
      if (keys[i] >>> shift === keys[i - 1] >>> shift) run++;
      else { runs.push(run); run = 1; }
    }
    runs.push(run);
    // (The median point's tile's count: the tiles, fewest first, till half the points.)
    runs.sort((a, b) => a - b);
    let seen = 0, median = 0;
    for (const r of runs) { seen += r; if (seen * 2 > count) { median = r; break; } }
    if (median <= perTile) return z;
  }
  return MAX_ZOOM;
}

/** The same of points and of the dots of shapes too small to see (tiny.js: each up to its _z).
 *  Those that would be shapes by the zoom the rest turn to circles at don't count. */
export function denseZoomOf(points, dots, options) {
  const all = (z) => [...points, ...dots.filter((d) => d.properties._z > z).map((d) => d.geometry.coordinates)];
  const zoom = denseZoom(all(0), options);
  return zoom == null ? null : denseZoom(all(zoom), options);
}
