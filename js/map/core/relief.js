// Hillshading: whether an area is hilly enough to shade by default. The
// shading itself is MapLibre's hillshade layer over Mapterhorn's terrain
// tiles (js/map/core/elevation.js), the ones the height profiles read.

/** A slope steeper than this (rise over run) counts as steep. */
export const STEEP = 0.1;
/** Shaded by default when at least this share of the area is steep. */
export const STEEP_SHARE = 0.1;
const SPOTS = 8; // spots across and up: 64 in all
const STEP = 250; // m between a spot and the two it's compared with

/**
 * The share of an area that's steep: at spots spread over its box, the
 * slope to points 250 m east and north. Spots without heights don't count.
 * @param {(p: number[]) => Promise<number | null>} heightAt
 * @param {number[]} bbox  [w, s, e, n]
 * @returns {Promise<number | null>}  null: no heights
 */
export async function steepShare(heightAt, [w, s, e, n]) {
  const dx = STEP / (111320 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  const dy = STEP / 110540;
  const spots = [];
  for (let i = 0.5; i < SPOTS; i++) for (let j = 0.5; j < SPOTS; j++) spots.push([w + ((e - w) * i) / SPOTS, s + ((n - s) * j) / SPOTS]);
  const slopes = await Promise.all(spots.map(async (p) => {
    const [h, hx, hy] = await Promise.all([p, [p[0] + dx, p[1]], [p[0], p[1] + dy]].map((q) => heightAt(q)));
    return [h, hx, hy].every((v) => typeof v === "number" && Number.isFinite(v)) ? Math.hypot(hx - h, hy - h) / STEP : null;
  }));
  const known = slopes.filter((x) => x !== null);
  return known.length ? known.filter((x) => x > STEEP).length / known.length : null;
}

/** Whether to shade: the map's own choice (true/false), else whether the area is hilly. */
export const shading = (choice, share) => (typeof choice === "boolean" ? choice : share !== null && share !== undefined && share >= STEEP_SHARE);
