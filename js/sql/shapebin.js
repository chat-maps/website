// A shape as whole numbers (#814), 1e-7 degrees each (OSM's own precision; the map's data is on
// a grid of ~0.6 m): pois' hidden column shape_bin, which the shape functions take as they
// take GeoJSON, with no text written, sent and parsed for each row. As int32s:
//   [MAGIC + type, parts, each part's points (a MultiPolygon's hole's, negative), x, y, …]
// and a collection's: [MAGIC + 7, shapes, (its length, the shape) each].
const TYPES = [null, "Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"];
const MAGIC = 0x53484200, E7 = 1e7; // ("SHB", and the type)
/** The types a shape_bin says, by shapeType's number. */
export const SHAPE_TYPES = TYPES;

/** A geometry with its coordinates to 7 decimals: as shape_bin has them, so its text is the same shape. */
export function neat(g) {
  const at = (c) => (typeof c === "number" ? Math.round(c * E7) / E7 : c.map(at));
  return g.geometries ? { ...g, geometries: g.geometries.map(neat) } : { ...g, coordinates: at(g.coordinates) };
}

/** A geometry as shape_bin (an Int32Array), or null: none. */
export function toBin(g) {
  const type = TYPES.indexOf(g?.type);
  if (type < 1) return null;
  if (type === 7) {
    const each = g.geometries.map(toBin).filter(Boolean);
    return Int32Array.from([MAGIC + 7, each.length, ...each.flatMap((b) => [b.length, ...b])]);
  }
  const c = g.coordinates;
  const parts = type === 1 ? [[c]] : type === 2 || type === 4 ? [c] : type === 6 ? c.flat() : c;
  const out = new Int32Array(2 + parts.length + 2 * parts.reduce((n, p) => n + p.length, 0));
  out[0] = MAGIC + type;
  out[1] = parts.length;
  let k = 2;
  if (type === 6) for (const rings of c) rings.forEach((r, i) => (out[k++] = i ? -r.length : r.length));
  else for (const p of parts) out[k++] = p.length;
  for (const p of parts) for (const q of p) { out[k++] = Math.round(q[0] * E7); out[k++] = Math.round(q[1] * E7); }
  return out;
}

/** The type (SHAPE_TYPES') of the shape at h[k], h's int32s to `end`; 0: not one. */
export function shapeType(h, k, end) {
  const t = end - k >= 2 ? h[k] - MAGIC : 0;
  return t >= 1 && t <= 7 ? t : 0;
}

/** The shape at h[k] as GeoJSON's object, or null. */
export function fromBin(h, k = 0, end = h.length) {
  const type = shapeType(h, k, end), n = h[k + 1];
  if (!type) return null;
  if (type === 7) {
    const geometries = [];
    for (let i = 0, at = k + 2; i < n; i++, at += 1 + h[at]) geometries.push(fromBin(h, at + 1, at + 1 + h[at]));
    return { type: TYPES[7], geometries };
  }
  const parts = [];
  for (let i = 0, at = k + 2 + n; i < n; i++) {
    const p = [];
    for (let j = Math.abs(h[k + 2 + i]); j > 0; j--, at += 2) p.push([h[at] / E7, h[at + 1] / E7]);
    parts.push(p);
  }
  if (type !== 6) return { type: TYPES[type], coordinates: type === 1 ? parts[0][0] : type === 2 || type === 4 ? parts[0] : parts };
  const polys = [];
  parts.forEach((p, i) => (h[k + 2 + i] < 0 ? polys.at(-1).push(p) : polys.push([p])));
  return { type: TYPES[6], coordinates: polys };
}

/** A shape_bin's bytes (a blob SQLite gave, anywhere in memory) as its int32s. */
export const intsOf = (b) => { const u = b.byteOffset % 4 ? b.slice() : b; return new Int32Array(u.buffer, u.byteOffset, u.byteLength >> 2); };

// (js/map/core/measure.js lineLength's sum, to the bit: each point's cosine worked out once.)
const R = 6371008.8, rad = (d) => (d * Math.PI) / 180;
/** Metres along the LineString at h[k]; null: not one (geometry.js length has the others). */
export function lineLengthOf(h, k, end) {
  if (shapeType(h, k, end) !== 2) return null;
  let m = 0, at = k + 3, lon1 = h[at] / E7, lat1 = h[at + 1] / E7, cos1 = Math.cos(rad(lat1));
  for (at += 2; at < end; at += 2) {
    const lon2 = h[at] / E7, lat2 = h[at + 1] / E7, cos2 = Math.cos(rad(lat2));
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + cos1 * cos2 * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    m += 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    lon1 = lon2; lat1 = lat2; cos1 = cos2;
  }
  return m;
}

/** Whether the shape at h[k] meets an outline (tables.js outlineOf's), by its box and its points
 *  alone: false, their boxes don't meet; true, a point of it is inside; null, neither says
 *  (or a collection): tables.js meetsPlace does. */
export function meetsOf(h, k, end, { box, has, geometry }) {
  if (shapeType(h, k, end) === 7) return null;
  const from = k + 2 + h[k + 1];
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (let i = from; i < end; i += 2) { const x = h[i], y = h[i + 1]; if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  if (w / E7 > box[2] || e / E7 < box[0] || s / E7 > box[3] || n / E7 < box[1]) return false;
  for (let i = from; i < end; i += 2) {
    const x = h[i] / E7, y = h[i + 1] / E7;
    // (Outside an area's box, not in it: no need to ask.)
    if (geometry && (x < box[0] || x > box[2] || y < box[1] || y > box[3])) continue;
    if (has([x, y])) return true;
  }
  return null;
}

/** Each point a shape at h[k] (to `end`) has that its convex hull can use: every point's, line's
 *  and polygon's outer ring's (holes are inside), a collection's shapes' too, as visit(x, y) in
 *  degrees (#833: hull, with no GeoJSON made). */
export function hullPointsOf(h, k, end, visit) {
  const type = shapeType(h, k, end), n = h[k + 1];
  if (!type) return;
  if (type === 7) {
    for (let i = 0, at = k + 2; i < n; i++, at += 1 + h[at]) hullPointsOf(h, at + 1, at + 1 + h[at], visit);
    return;
  }
  for (let i = 0, at = k + 2 + n; i < n; i++) {
    const m = Math.abs(h[k + 2 + i]);
    // (A Polygon's rings after its first, a MultiPolygon's negative counts: holes.)
    const hole = (type === 3 && i > 0) || (type === 6 && h[k + 2 + i] < 0);
    if (!hole) for (let j = 0; j < m; j++) visit(h[at + 2 * j] / E7, h[at + 2 * j + 1] / E7);
    at += 2 * m;
  }
}

/** Shapes (shape_bins, as bytes) as one shape_bin: a collection of them, each as it is (#833:
 *  collect of shape_bin). As bytes. */
export function binCollection(bins) {
  const each = bins.map(intsOf).filter((h) => shapeType(h, 0, h.length));
  const out = new Int32Array(2 + each.reduce((n, h) => n + 1 + h.length, 0));
  out[0] = MAGIC + 7; out[1] = each.length;
  let k = 2;
  for (const h of each) { out[k++] = h.length; out.set(h, k); k += h.length; }
  return new Uint8Array(out.buffer);
}
