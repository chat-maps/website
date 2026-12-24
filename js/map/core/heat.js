// Heatmaps: a point layer drawn as a smoothed density of a number field
// (style.heat, a field key such as "census.pop"), as MapLibre's heatmap
// layer draws it, read as so many per km² at every zoom.
//
// MapLibre adds each point to the heatmap unnormalised: weight × intensity ×
// GAUSS × exp(−4.5·(d/r)²), r the radius in pixels. With r fixed on the
// ground (HEAT_RADIUS_M, turned into pixels by zoom), the sum at a spot is a
// smoothed density, the same at every zoom; `intensity` scales it so that 1
// (the top colour) is `top` per km².

import { NUMBER_COLORS } from "../plugins/index.js";

export const HEAT_RADIUS_M = 400;
const GAUSS = 0.3989422804014327; // MapLibre's GAUSS_COEF
const K = 4.5; // −0.5·3·3: MapLibre's kernel, exp(−K·(d/r)²)
const EARTH = 40075016.686; // m around the equator
export const HEAT_OPACITY = 0.8;

// The kernel's integral over the plane, in km²: what one person adds up to.
const kernelArea = (rKm) => (Math.PI * rKm * rKm) / K;

// Zoomed out, HEAT_RADIUS_M is a few pixels and each block draws as its own
// speck (a whole city at zoom 10: 7 px): the radius is at least MIN_PX there,
// wider on the ground, the intensity lower to match, so it's still so many
// per km², averaged over more.
export const MIN_PX = 20;
const mPerPx = (lat, z) => (EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z);
/** The radius on the ground at a zoom, in m: HEAT_RADIUS_M, or MIN_PX's worth if that's more. */
export const groundRadius = (lat, z) => Math.max(HEAT_RADIUS_M, MIN_PX * mPerPx(lat, z));
const ZOOMS = [...Array(23).keys()];

/** The radius in pixels, by zoom, at a latitude (a MapLibre expression). */
export function heatRadius(lat) {
  return ["interpolate", ["exponential", 2], ["zoom"], ...ZOOMS.flatMap((z) => [z, groundRadius(lat, z) / mPerPx(lat, z)])];
}

/** MapLibre's heatmap-intensity for 1 (the top colour) to be `top` per km², by zoom (a MapLibre expression). */
export function heatIntensity(top, lat) {
  const at = (z) => 1 / (GAUSS * kernelArea(groundRadius(lat, z) / 1000) * top);
  return ["interpolate", ["exponential", 2], ["zoom"], ...ZOOMS.flatMap((z) => [z, at(z)])];
}

/** The colours, by heatmap density 0..1: clear at none, fading in to the
 * first of the number colours (js/map/plugins/: viridis) by a sixth, then the rest, low to high. */
export function heatColor() {
  const [first] = NUMBER_COLORS;
  const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",")},${a})`;
  const from = 1 / 6;
  const stops = NUMBER_COLORS.flatMap((c, i) => [from + ((1 - from) * i) / (NUMBER_COLORS.length - 1), c]);
  return ["interpolate", ["linear"], ["heatmap-density"], 0, rgba(first, 0), from / 2, rgba(first, 0.35), ...stops];
}

/** A number rounded up to a round one: 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6 or 8 times a power of ten. */
export function niceCeil(x) {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((v) => v >= x - 1e-9);
}

// About how wide the map is, in px, for the zoom that shows all the points.
const VIEW_PX = 800;

/**
 * The density to give the top colour: the smoothed density where people
 * are (once per patch of ground), its 95th percentile, rounded up to a nice number, so the densest few
 * spots are all the top colour. Smoothed as the map smooths them at the
 * zoom that shows them all (a whole city, zoomed out: wider than
 * HEAT_RADIUS_M, see MIN_PX). `points`: [[lon, lat, weight]].
 */
export function heatTop(points) {
  const pts = points.filter(([, , w]) => w > 0);
  if (!pts.length) return 1;
  const lat0 = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180), ky = 110.57;
  const span = Math.max(...[0, 1].map((k) => (Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]))) * (k ? ky : kx))) * 1000; // m
  const zoom = Math.log2((EARTH * Math.cos((lat0 * Math.PI) / 180) * VIEW_PX) / (512 * Math.max(span, 1)));
  const r = groundRadius(lat0, Math.floor(zoom)) / 1000;
  // Points in cells of 3r (past that, the kernel is nothing): only neighbours' count.
  const cell = 3 * r;
  const xy = pts.map(([lon, lat, w]) => [lon * kx, lat * ky, w]);
  const grid = new Map();
  for (const p of xy) {
    const k = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
    (grid.get(k) || grid.set(k, []).get(k)).push(p);
  }
  const area = kernelArea(r);
  // Sampled once per patch of ground r across that has people, not per
  // point: many small blocks downtown would otherwise outweigh the rest.
  const patches = new Map();
  for (const p of xy) patches.set(`${Math.floor(p[0] / r)},${Math.floor(p[1] / r)}`, p);
  const dens = [...patches.values()].map(([x, y]) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    let s = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const [qx, qy, w] of grid.get(`${cx + i},${cy + j}`) || []) s += w * Math.exp((-K * ((qx - x) ** 2 + (qy - y) ** 2)) / (r * r));
    }
    return s / area;
  }).sort((a, b) => a - b);
  return niceCeil(dens[Math.min(dens.length - 1, Math.floor(0.95 * dens.length))]);
}

/** A point feature's [lon, lat] (a MultiPoint's first), or null. */
export const pointOf = (f) => (f.geometry?.type === "Point" ? f.geometry.coordinates : f.geometry?.type === "MultiPoint" ? f.geometry.coordinates[0] : null);
