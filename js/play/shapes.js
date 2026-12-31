// SPDX-License-Identifier: AGPL-3.0-only
// What map() draws: rows' shapes, as GeoJSON.
const TYPES = new Set(["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"]);
export const isShape = (v) => !!v && TYPES.has(v.type) && Array.isArray(v.coordinates);

/** A row's shape: its `shape`, else its `geom`, else the first it has. (Or the row is one.) */
export function shapeOf(row) {
  if (isShape(row)) return row;
  if (!row || typeof row !== "object") return null;
  return [row.shape, row.geom, ...Object.values(row)].find(isShape) || null;
}
/** Rows (or one, or a shape) as a FeatureCollection; each feature has its row's number, and its
 *  color, width and label, which a row can give, or `how` for them all. */
export function featuresOf(rows, how = {}) {
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  const features = list.flatMap((row, i) => {
    const geometry = shapeOf(row);
    if (!geometry) return [];
    const of = (k) => (isShape(row) ? undefined : row[k]) ?? how[k];
    const properties = { row: i, color: String(of("color") ?? "#2563eb"), width: Number(of("width")) || 2 };
    if (of("label") != null) properties.label = String(of("label"));
    return [{ type: "Feature", geometry, properties }];
  });
  return { type: "FeatureCollection", features };
}
/** The box of some shapes: [w, s, e, n], or null of none. */
export function boxOf(shapes) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (c) => {
    if (typeof c[0] !== "number") return c.forEach(add);
    b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
  };
  for (const g of shapes) add(g.coordinates);
  return b.every(Number.isFinite) ? b : null;
}
/** The box that far round a point. */
export function boxRound({ coordinates: [lon, lat] }, metres) {
  const up = metres / 111320, across = up / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  return [lon - across, lat - up, lon + across, lat + up];
}
