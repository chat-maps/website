// Sizes by zoom: lines, dots and the gaps between routes are as their layer
// says at neighbourhood zoom (13), thinner zoomed out (half at 10, where a
// whole ski region or city would otherwise be a blob) and thicker zoomed in
// (double at 16), within limits.

export const ZOOM_REF = 13;
const MIN = 0.35;
const MAX = 2.5;

/** How much a layer's sizes are scaled at zoom z. */
export const zoomFactor = (z) => Math.max(MIN, Math.min(MAX, 2 ** ((z - ZOOM_REF) / 3)));

/**
 * A MapLibre value that follows the zoom: `size(f, z)` (a number or an
 * expression) at each whole zoom z, f its factor there, eased between.
 */
export function byZoom(size) {
  const stops = [];
  for (let z = 8; z <= 17; z++) stops.push(z, size(zoomFactor(z), z));
  return ["interpolate", ["linear"], ["zoom"], ...stops];
}

/**
 * Routes in their own colours are drawn side by side from this zoom in;
 * further out, as one line per street, wider the more routes run on it
 * (js/map/core/bundle.js corridors).
 */
export const ROUTES_FROM = 12;

/** Arrows along lines are shown from this zoom in: further out they crowd the lines. */
export const ARROWS_FROM = 12;
