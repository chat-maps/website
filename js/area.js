// The map's area: geometry helpers for keeping only features inside it.
// Pure functions, no DOM. An area is a list of GeoJSON (Multi)Polygon
// geometries; the map view is one rectangle.

/** A [w, s, e, n] box as a Polygon. */
export function boxPolygon([w, s, e, n]) {
  return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}

/**
 * Everything outside the area, as one Polygon: the world with the area's
 * outlines as holes. Drawn over the map to dim what lies outside the area.
 */
export function outsideArea(area) {
  const holes = area.flatMap((g) => (g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map((p) => p[0]) : []));
  return { type: "Polygon", coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]], ...holes] };
}

/** Union of [w, s, e, n] boxes. */
export function unionBox(boxes) {
  return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

// Ray casting; points on an edge may go either way.
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(pt, rings) {
  return inRing(pt, rings[0]) && !rings.slice(1).some((hole) => inRing(pt, hole));
}

/** Is a [lon, lat] point inside any of the area's (Multi)Polygons? */
export function inArea(pt, area) {
  return area.some((g) =>
    g.type === "Polygon" ? inPolygon(pt, g.coordinates) : g.type === "MultiPolygon" && g.coordinates.some((p) => inPolygon(pt, p)),
  );
}

// Grid of n×n sample points over a ring's box.
function grid(ring, n) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [w, e, s, nn] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pts = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pts.push([w + ((i + 0.5) / n) * (e - w), s + ((j + 0.5) / n) * (nn - s)]);
  return pts;
}

// Sample points spread over the area itself (cached per area).
const areaSampleCache = new WeakMap();
function areaSamples(area) {
  if (!areaSampleCache.has(area)) {
    const outers = area.flatMap((g) => (g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((p) => p[0])));
    const pts = grid(outers.flat(), 60).filter((p) => inArea(p, area));
    areaSampleCache.set(area, pts);
  }
  return areaSampleCache.get(area);
}

// A polygon belongs to the area when a good part of it is inside the area
// (a district within the city), or it covers a good part of the area (a big
// rural district that takes in one corner of the city). Neighbours that only
// share a border do neither.
export const MIN_SHARE_OF_FEATURE = 0.25;
export const MIN_SHARE_OF_AREA = 0.05;

function polygonInArea(rings, area) {
  const own = grid(rings[0], 24).filter((p) => inPolygon(p, rings));
  if (own.length && own.filter((p) => inArea(p, area)).length / own.length >= MIN_SHARE_OF_FEATURE) return true;
  const samples = areaSamples(area);
  return samples.length > 0 && samples.filter((p) => inPolygon(p, rings)).length / samples.length >= MIN_SHARE_OF_AREA;
}

/**
 * Does a feature belong to the area? Points: inside it. Lines: any vertex
 * inside (a river through town counts). Polygons: see polygonInArea.
 */
export function featureInArea(feature, area) {
  const g = feature.geometry;
  if (!g) return false;
  switch (g.type) {
    case "Point":
      return inArea(g.coordinates, area);
    case "MultiPoint":
    case "LineString":
      return g.coordinates.some((p) => inArea(p, area));
    case "MultiLineString":
      return g.coordinates.some((line) => line.some((p) => inArea(p, area)));
    case "Polygon":
      return polygonInArea(g.coordinates, area);
    case "MultiPolygon":
      return g.coordinates.some((p) => polygonInArea(p, area));
    case "GeometryCollection":
      return g.geometries.some((x) => featureInArea({ geometry: x }, area));
    default:
      return false;
  }
}

// Where segment p→q crosses segment a→b, as a fraction of p→q (or null).
function crossing(p, q, a, b) {
  const r = [q[0] - p[0], q[1] - p[1]];
  const s = [b[0] - a[0], b[1] - a[1]];
  const d = r[0] * s[1] - r[1] * s[0];
  if (d === 0) return null;
  const t = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / d;
  const u = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / d;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

const areaRings = (area) => area.flatMap((g) => (g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : []));

/**
 * A line's parts inside and outside the area, cut where it crosses the
 * area's outline: { inside: [line…], outside: [line…] }.
 */
export function splitLine(coords, area) {
  const rings = areaRings(area);
  const out = { inside: [], outside: [] };
  if (!coords.length) return out;
  let inside = inArea(coords[0], area);
  let run = [coords[0]];
  const finish = () => run.length > 1 && out[inside ? "inside" : "outside"].push(run);
  for (let i = 1; i < coords.length; i++) {
    const [p, q] = [coords[i - 1], coords[i]];
    const ts = [];
    for (const ring of rings) for (let j = 1; j < ring.length; j++) {
      const t = crossing(p, q, ring[j - 1], ring[j]);
      if (t !== null) ts.push(t);
    }
    for (const t of ts.sort((x, y) => x - y)) {
      const x = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
      run.push(x);
      finish();
      inside = !inside;
      run = [x];
    }
    run.push(q);
  }
  finish();
  return out;
}

const lineParts = (g) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : null);

/**
 * Keep only the features that belong to the area. Lines that run out of it
 * are cut at its outline: the part inside stays as the feature, the part
 * outside becomes a feature of its own with the property _outside: true, to
 * draw as context.
 */
export function clipToArea(fc, area) {
  const features = [];
  for (const f of fc.features) {
    if (!featureInArea(f, area)) continue;
    const lines = f.geometry && lineParts(f.geometry);
    if (!lines) {
      features.push(f);
      continue;
    }
    const parts = { inside: [], outside: [] };
    for (const l of lines) {
      const s = splitLine(l, area);
      parts.inside.push(...s.inside);
      parts.outside.push(...s.outside);
    }
    if (!parts.outside.length) features.push(f);
    else {
      if (parts.inside.length) features.push({ ...f, geometry: { type: "MultiLineString", coordinates: parts.inside } });
      features.push({ ...f, properties: { ...f.properties, _outside: true }, geometry: { type: "MultiLineString", coordinates: parts.outside } });
    }
  }
  return { ...fc, features };
}

/** The features of a layer that are in the area (not the _outside parts). */
export const insideOnly = (fc) => ({ ...fc, features: fc.features.filter((f) => !f.properties?._outside) });
