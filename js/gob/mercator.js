// SPDX-License-Identifier: AGPL-3.0-only
// GeoDesk coordinates: int32 Web Mercator covering the full 32-bit range,
// and the tile grid laid over it.

const MAP_WIDTH = 4294967294.9999;
const TWO_31 = 2 ** 31;

export const lonFromX = (x) => (x * 360) / MAP_WIDTH;
export const latFromY = (y) => (Math.atan(Math.exp((y * Math.PI * 2) / MAP_WIDTH)) * 360) / Math.PI - 90;
export const xFromLon = (lon) => Math.round((MAP_WIDTH * lon) / 360);
export const yFromLat = (lat) =>
  Math.round(Math.log(Math.tan(((lat + 90) * Math.PI) / 360)) * (MAP_WIDTH / 2 / Math.PI));

const MAX_LAT = 85.0511287;
const clampLat = (lat) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));

// [west, south, east, north] in degrees -> {minX, minY, maxX, maxY} in GeoDesk units
export function boxFromBbox([w, s, e, n]) {
  return {
    minX: Math.max(-TWO_31, xFromLon(w)),
    minY: yFromLat(clampLat(s)),
    maxX: Math.min(TWO_31 - 1, xFromLon(e)),
    maxY: yFromLat(clampLat(n)),
  };
}

export function bboxFromBox(b) {
  return [lonFromX(b.minX), latFromY(b.minY), lonFromX(b.maxX), latFromY(b.maxY)];
}

export const columnFromX = (x, zoom) => Math.floor((x + TWO_31) / 2 ** (32 - zoom));
export const rowFromY = (y, zoom) => Math.floor((TWO_31 - 1 - y) / 2 ** (32 - zoom));

// Bounds of tile (zoom, col, row), inclusive, in GeoDesk units.
export function tileBounds(zoom, col, row) {
  const extent = 2 ** (32 - zoom);
  const minX = zoom === 0 ? -TWO_31 : (col - 2 ** (zoom - 1)) * extent;
  const maxY = TWO_31 - 1 - row * extent;
  return { minX, minY: maxY - extent + 1, maxX: minX + extent - 1, maxY };
}

export const boxesIntersect = (a, b) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
