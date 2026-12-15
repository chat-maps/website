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
 * (js/core/bundle.js corridors).
 */
export const ROUTES_FROM = 12;

/** Arrows along lines are shown from this zoom in: further out they crowd the lines. */
export const ARROWS_FROM = 12;

/**
 * A circle radius by zoom (from byZoom) for points, but for a building
 * that the data gives as a point inside it ("@pt", the power of two of its
 * bigger side in metres, js/core/outlines.js) one about its size on the
 * map, so zoomed out its dots look like the footprints they stand for. Its
 * metres per pixel are at latitude 45°.
 */
export function buildingOr(radius) {
  const [kind, how, input, ...stops] = radius;
  for (let i = 0; i < stops.length; i += 2) {
    const perMetre = 2 ** stops[i] / 55346;
    stops[i + 1] = ["case", ["has", "@pt"], ["max", 0.75, ["*", 0.4 * perMetre, ["^", 2, ["get", "@pt"]]]], stops[i + 1]];
  }
  return [kind, how, input, ...stops];
}
