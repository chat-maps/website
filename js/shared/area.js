// The map's area: geometry helpers for keeping only features inside it.
// Pure functions, no DOM. An area is a list of GeoJSON (Multi)Polygon
// geometries; the map view is one rectangle.

import polygonClipping from "../lib/polygon-clipping.js";

/** A [w, s, e, n] box as a Polygon. */
export function boxPolygon([w, s, e, n]) {
  return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}

const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

// The polygons in groups whose boxes meet, one way or another: only those can overlap or
// touch. (A country's islands: France's 91 parts, merged all together, took 0.3 s; its
// Polynesia's boxes meet, the rest are apart.)
function meeting(polygons) {
  const boxes = polygons.map((p, i) => [...ringBox(p[0] || []), i]).sort((a, b) => a[0] - b[0]);
  const parent = polygons.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length && boxes[j][0] <= boxes[i][2]; j++) {
      if (boxes[j][1] <= boxes[i][3] && boxes[j][3] >= boxes[i][1]) parent[find(boxes[j][4])] = find(boxes[i][4]);
    }
  }
  const groups = new Map();
  polygons.forEach((p, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); });
  return [...groups.values()];
}
// Is any polygon's box inside one of another's holes' boxes?
function nested(polygons) {
  const holes = polygons.flatMap((p, i) => p.slice(1).map((h) => [...ringBox(h), i]));
  if (!holes.length) return false;
  return polygons.some((p, i) => {
    const [w, s, e, n] = ringBox(p[0] || []);
    return holes.some(([hw, hs, he, hn, j]) => j !== i && w >= hw && e <= he && s >= hs && n <= hn);
  });
}
// Outlines whose polygons don't overlap (areaOutline's merged ones): outsideArea needn't cut.
const disjoint = new WeakSet();

// A ring wound one way: counterclockwise (an outer ring's, RFC 7946) or clockwise (a hole's).
const signedArea = (ring) => ring.reduce((a, [x, y], i) => { const [x2, y2] = ring[(i + 1) % ring.length]; return a + x * y2 - x2 * y; }, 0);
const wound = (ring, ccw) => ((signedArea(ring) > 0) === ccw ? ring : [...ring].reverse());

// The last area merged, and its outline (areas are redrawn often, merged rarely).
let merged = { area: [], outline: null };

/**
 * The area's places as one outline: a MultiPolygon of their union, where
 * places overlap (a ski area over its town) or touch, for drawing the
 * area's edge and the dimming outside it. (Keeping features inside the
 * area needs none: inArea asks whether a point is in any of them.)
 */
export function areaOutline(area) {
  if (area.length === merged.area.length && area.every((g, i) => g === merged.area[i])) return merged.outline;
  let outline;
  try {
    const parts = area.flatMap(polys);
    outline = { type: "MultiPolygon", coordinates: meeting(parts).flatMap((g) => (g.length > 1 ? polygonClipping.union(...g.map((p) => [p])) : g)) };
    disjoint.add(outline);
  } catch (err) {
    console.warn("Couldn't merge the area's outlines:", err);
    outline = { type: "MultiPolygon", coordinates: area.flatMap(polys) };
  }
  merged = { area: [...area], outline };
  return outline;
}

/**
 * Everything outside the area: the world less the area's outline, drawn
 * over the map to dim what lies outside. (Holes for the places one by one
 * would overlap where they do, which renders differently at each zoom.)
 */
// (Per outline: the map redraws its area often, and France's takes a fifth of a second.)
const outsideCache = new WeakMap();
export function outsideArea(area) {
  const world = [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]];
  const outline = areaOutline(area);
  if (outsideCache.has(outline)) return outsideCache.get(outline);
  let outside;
  const [w, s, e, n] = outline.coordinates.length ? ringBox(outline.coordinates.flatMap((p) => p[0] || [])) : [0, 0, 0, 0];
  // Its polygons apart, inside the world's box, none in another's hole (an island in a
  // lake): the world with them as holes, and their holes (a lake, an enclave) as islands
  // of outside, without cutting (France's: 0.2 s).
  if (w > -180 && e < 180 && s > -85 && n < 85 && disjoint.has(outline) && !nested(outline.coordinates)) {
    outside = { type: "MultiPolygon", coordinates: [[wound(world[0], true), ...outline.coordinates.map((p) => wound(p[0], false))], ...outline.coordinates.flatMap((p) => p.slice(1).map((h) => [wound(h, true)]))] };
  } else try {
    outside = { type: "MultiPolygon", coordinates: polygonClipping.difference(world, ...outline.coordinates.map((p) => [p])) };
  } catch (err) {
    console.warn("Couldn't cut the area out of the world:", err);
    outside = { type: "Polygon", coordinates: [world[0], ...outline.coordinates.map((p) => p[0])] };
  }
  outsideCache.set(outline, outside);
  return outside;
}

/**
 * An outline's edges as lines, but those along 180°: where OSM cuts a place there, the two
 * sides' edges, not the place's (Fiji's, #1342).
 */
export function edgeLines(outline) {
  const at180 = (a, b) => Math.abs(a[0]) >= 179.9999 && Math.abs(b[0]) >= 179.9999;
  const lines = [];
  const rings = outline?.type === "Polygon" ? outline.coordinates : (outline?.coordinates || []).flat();
  for (const ring of rings) {
    let line = [ring[0]];
    for (let i = 1; i < ring.length; i++) {
      if (at180(ring[i - 1], ring[i])) { if (line.length > 1) lines.push(line); line = [ring[i]]; }
      else line.push(ring[i]);
    }
    if (line.length > 1) lines.push(line);
  }
  return { type: "MultiLineString", coordinates: lines };
}

/** Union of [w, s, e, n] boxes. */
export function unionBox(boxes) {
  if (boxes.some(crosses)) return circleUnion(boxes);
  return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

// Boxes across 180° (#1315): [w, s, e, n] with w > e, from w east to e (North America's
// [172.11, 5.52, -10.03, 83.88], from the Aleutians to Greenland).
/** Whether a box crosses 180°. */
export const crosses = (b) => typeof b?.[0] === "number" && b[0] > b[2];
/** A box as boxes that don't cross 180°: its two halves, or itself. */
export const boxParts = (b) => (crosses(b) ? [[b[0], b[1], 180, b[3]], [-180, b[1], b[2], b[3]]] : [b]);
/** A box that doesn't cross 180°: one across it as the globe's width, as it was. */
export const plainBox = (b) => (b && crosses(b) ? [-180, b[1], 180, b[3]] : b);
/** Its width in degrees. */
export const boxWidth = (b) => b[2] - b[0] + (crosses(b) ? 360 : 0);
// The smallest box round these, on the circle: the widest gap between them is left out.
function circleUnion(boxes) {
  const iv = boxes.flatMap(boxParts).map((b) => [b[0], b[2]]).sort((a, b) => a[0] - b[0]);
  const m = [];
  for (const v of iv) if (m.length && v[0] <= m.at(-1)[1]) m.at(-1)[1] = Math.max(m.at(-1)[1], v[1]); else m.push([...v]);
  const s = Math.min(...boxes.map((b) => b[1])), n = Math.max(...boxes.map((b) => b[3]));
  let best = { gap: m[0][0] + 360 - m.at(-1)[1], w: m[0][0], e: m.at(-1)[1] };
  for (let i = 1; i < m.length; i++) if (m[i][0] - m[i - 1][1] > best.gap) best = { gap: m[i][0] - m[i - 1][1], w: m[i][0], e: m[i - 1][1] };
  return best.gap <= 0 ? [-180, s, 180, n] : [best.w, s, best.e, n];
}

/** Is a [lon, lat] point inside any of the area's (Multi)Polygons? */
export function inArea([x, y], area) {
  for (const g of areaIndex(area)) {
    if (x < g.w || x > g.e || y < g.s || y > g.n) continue;
    // Ray casting (a point on an edge may go either way) over the edges
    // that cross the point's band: within one
    // (Multi)Polygon, an odd count of crossings is inside an outer ring and
    // not in a hole.
    const edges = g.bands[Math.min(g.bands.length - 1, Math.floor((y - g.s) / g.h))];
    let inside = false;
    for (let i = 0; i < edges.length; i += 4) {
      const xi = edges[i], yi = edges[i + 1], xj = edges[i + 2], yj = edges[i + 3];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

// Per area, per polygon: its box and its edges sorted into horizontal
// bands, so a point is tested against the few edges level with it rather
// than a city outline's thousands (the area test runs for every feature).
// (Per polygon, not per geometry: France's MultiPolygon, its overseas parts with it, has a box
// from 50°S to 51°N, so the mainland had a tenth of the bands, each with thousands of edges.)
const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
const BANDS = 256;
// (Finer for a detailed outline: a band per 16 of its points, up to 4096: a country's coast.)
const bandsFor = (points) => Math.max(1, Math.min(4096, Math.max(BANDS, points >> 4), points));
const areaIndexCache = new WeakMap();
function areaIndex(area) {
  let index = areaIndexCache.get(area);
  if (index) return index;
  index = area.flatMap(polygonsOf).map((rings) => {
    const pts = rings.flat();
    if (!pts.length) return null;
    const [w, s, e, n] = ringBox(pts); // no spread: rings can have 100k+ points
    // (No more bands than points: a park's few edges, thousands of parks.)
    const count = bandsFor(pts.length);
    const h = (n - s) / count || 1;
    const bands = Array.from({ length: count }, () => []);
    const band = (y) => Math.min(count - 1, Math.floor((y - s) / h));
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi === yj) continue; // never crossed
        for (let b = band(Math.min(yi, yj)); b <= band(Math.max(yi, yj)); b++) bands[b].push(xi, yi, xj, yj);
      }
    }
    return { w, e, s, n, h, bands };
  }).filter(Boolean);
  areaIndexCache.set(area, index);
  return index;
}

/** [w, s, e, n] of points, by a loop: spreading 100k+ points into Math.min overflows the stack. */
export function ringBox(ring) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of ring) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

// Grid of n×n sample points over a ring's box.
function grid(ring, n) {
  const [w, s, e, nn] = ringBox(ring);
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

// The share of a polygon inside the area, by samples over it; null when none
// of its samples fall in it (too thin to sample).
function shareInside(rings, area) {
  const shape = [{ type: "Polygon", coordinates: rings }]; // indexed once, tested hundreds of times
  const own = grid(rings[0], 24).filter((p) => inArea(p, shape));
  return own.length ? own.filter((p) => inArea(p, area)).length / own.length : null;
}

// Whether a polygon covers a good part of the area.
function coversArea(rings, area) {
  const samples = areaSamples(area);
  if (!samples.length) return false;
  // Only samples within the polygon's box can be in it: often too few.
  const [w, s, e, n] = ringBox(rings[0]);
  const near = samples.filter(([x, y]) => x >= w && x <= e && y >= s && y <= n);
  if (near.length / samples.length < MIN_SHARE_OF_AREA) return false;
  const shape = [{ type: "Polygon", coordinates: rings }];
  return near.filter((p) => inArea(p, shape)).length / samples.length >= MIN_SHARE_OF_AREA;
}

// Whether any of the area's edges comes within a box: when none does, the
// box (and all in it) is wholly inside the area or wholly outside it.
function edgesNear([w, s, e, n], area) {
  const { geoms, flat } = edgeIndex(area);
  for (const g of geoms) {
    if (e < g.w || w > g.e || n < g.s || s > g.n) continue;
    const b1 = g.band(n);
    for (let b = g.band(s); b <= b1; b++) {
      for (const k of g.bands[b]) {
        const o = k * 4, xa = flat[o], ya = flat[o + 1], xb = flat[o + 2], yb = flat[o + 3];
        if ((xa >= w || xb >= w) && (xa <= e || xb <= e) && (ya >= s || yb >= s) && (ya <= n || yb <= n)) return true;
      }
    }
  }
  return false;
}

// Any point of the lines in the area? By their box first: one no part of the area's comes
// near is out; one no edge comes into is wholly in or out, as its first point is. (A train
// route across Spain was its every point against France's 91 polygons, #1124's query.)
function linesInArea(lines, area) {
  const pts = lines.flat();
  if (!pts.length) return false;
  const [w, s, e, n] = ringBox(pts);
  if (!areaIndex(area).some((g) => !(e < g.w || w > g.e || n < g.s || s > g.n))) return false;
  if (!edgesNear([w, s, e, n], area)) return inArea(pts[0], area);
  return pts.some((p) => inArea(p, area));
}

function polygonInArea(rings, area) {
  // Most features (a building in a city) are far from the area's outline:
  // then one point says it all, without sampling (issue #174).
  if (rings[0]?.length && !edgesNear(ringBox(rings[0]), area)) return inArea(rings[0][0], area);
  const share = shareInside(rings, area);
  return (share !== null && share >= MIN_SHARE_OF_FEATURE) || coversArea(rings, area);
}

// A rough size, to weigh a shape's parts (square degrees, outer ring).
const ringSize = (ring) => Math.abs(ring.reduce((a, [x, y], i) => { const [x2, y2] = ring[(i + 1) % ring.length]; return a + x * y2 - x2 * y; }, 0)) / 2;

// A shape in parts is judged whole: by the share of all of it inside, so a
// big rural district with a few islands inside the city doesn't belong to it.
function multiPolygonInArea(polygons, area) {
  let total = 0, inside = 0;
  for (const rings of polygons) {
    const size = ringSize(rings[0]);
    // (A part far from the area's outline, as polygonInArea's: wholly in or out, one point
    // says which, not hundreds of samples. A park's hundreds of islands, #174's again.)
    const far = rings[0]?.length && !edgesNear(ringBox(rings[0]), area);
    const share = far ? (inArea(rings[0][0], area) ? 1 : 0) : shareInside(rings, area) ?? (inArea(rings[0][0], area) ? 1 : 0);
    total += size;
    inside += size * share;
  }
  return (total > 0 && inside / total >= MIN_SHARE_OF_FEATURE) || polygons.some((rings) => coversArea(rings, area));
}

/** A FeatureCollection with only the features that belong to `area` (all of them with no area). */
export const keepInArea = (fc, area) => (area ? { ...fc, features: fc.features.filter((f) => featureInArea(f, area)) } : fc);

/**
 * Does a feature belong to the area? Points: inside it. Lines: any vertex
 * inside (a river through town counts). Polygons: see polygonInArea; shapes
 * in parts, multiPolygonInArea.
 */
export function featureInArea(feature, area) {
  const g = feature.geometry;
  if (!g) return false;
  switch (g.type) {
    case "Point":
      return inArea(g.coordinates, area);
    case "MultiPoint":
    case "LineString":
      return linesInArea([g.coordinates], area);
    case "MultiLineString":
      return linesInArea(g.coordinates, area);
    case "Polygon":
      return polygonInArea(g.coordinates, area);
    case "MultiPolygon":
      return g.coordinates.length === 1 ? polygonInArea(g.coordinates[0], area) : multiPolygonInArea(g.coordinates, area);
    case "GeometryCollection":
      return g.geometries.some((x) => featureInArea({ geometry: x }, area));
    default:
      return false;
  }
}

// Per area: its outline's edges, and for each polygon its box and its
// edges sorted into horizontal bands, so a segment is tested against the few
// edges level with it rather than all of a city outline's thousands. (Per polygon, as
// areaIndex's.)
const edgeIndexCache = new WeakMap();
function edgeIndex(area) {
  let index = edgeIndexCache.get(area);
  if (index) return index;
  const edges = [];
  const geoms = [];
  for (const rings of area.flatMap(polygonsOf)) {
    const first = edges.length;
    let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
    for (const ring of rings) {
      for (let j = 1; j < ring.length; j++) edges.push([ring[j - 1], ring[j]]);
      for (const [x, y] of ring) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
    }
    if (edges.length === first) continue;
    const count = bandsFor(edges.length - first);
    const h = (n - s) / count || 1;
    const bands = Array.from({ length: count }, () => []);
    const band = (y) => Math.max(0, Math.min(count - 1, Math.floor((y - s) / h)));
    for (let k = first; k < edges.length; k++) {
      const [[, ya], [, yb]] = edges[k];
      for (let b = band(Math.min(ya, yb)); b <= band(Math.max(ya, yb)); b++) bands[b].push(k);
    }
    geoms.push({ w, e, s, n, h, bands, band });
  }
  // (Flat too, for splitLine: [xa, ya, xb, yb] an edge; and a mark per edge, for testing
  // one that spans several bands once a segment without a Set each.)
  const flat = new Float64Array(edges.length * 4);
  edges.forEach(([[xa, ya], [xb, yb]], k) => flat.set([xa, ya, xb, yb], k * 4));
  index = { edges, geoms, flat, marks: new Uint32Array(edges.length), mark: 0 };
  edgeIndexCache.set(area, index);
  return index;
}

/**
 * A line's parts inside and outside the area, cut where it crosses the
 * area's outline: { inside: [line…], outside: [line…] }.
 */
export function splitLine(coords, area) {
  const index = edgeIndex(area);
  const out = { inside: [], outside: [] };
  if (!coords.length) return out;
  let inside = inArea(coords[0], area);
  let run = [coords[0]];
  const finish = () => run.length > 1 && out[inside ? "inside" : "outside"].push(run);
  const ts = [];
  for (let c = 0; c < coords.length - 1; c += STRETCH) {
    const end = Math.min(coords.length - 1, c + STRETCH);
    // A stretch with no edge of the outline near: none of its segments crosses it (most of
    // a route's, away from the border).
    if (!edgesNear(ringBox(coords.slice(c, end + 1)), area)) {
      for (let i = c + 1; i <= end; i++) run.push(coords[i]);
      continue;
    }
    for (let i = c + 1; i <= end; i++) {
      const p = coords[i - 1], q = coords[i];
      ts.length = 0;
      crossings(p, q, index, ts);
      for (const t of ts.sort((x, y) => x - y)) {
        const x = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
        run.push(x);
        finish();
        inside = !inside;
        run = [x];
      }
      run.push(q);
    }
  }
  finish();
  return out;
}

// Segments a line's tested in at once, for edges near (splitLine).
const STRETCH = 32;

// Where segment p→q crosses the outline's edges, as fractions of p→q, into ts: as crossing,
// over the edges level with it, each once.
function crossings(p, q, index, ts) {
  const { geoms, flat, marks } = index;
  const px = p[0], py = p[1], rx = q[0] - px, ry = q[1] - py;
  const lo = Math.min(py, q[1]), hi = Math.max(py, q[1]), left = Math.min(px, q[0]), right = Math.max(px, q[0]);
  const mark = (index.mark = (index.mark + 1) >>> 0 || 1);
  for (const g of geoms) {
    if (right < g.w || left > g.e || hi < g.s || lo > g.n) continue;
    const b1 = g.band(hi);
    for (let b = g.band(lo); b <= b1; b++) {
      for (const k of g.bands[b]) {
        if (marks[k] === mark) continue;
        marks[k] = mark;
        const o = k * 4, ax = flat[o], ay = flat[o + 1], bx = flat[o + 2], by = flat[o + 3];
        if ((ax < left && bx < left) || (ax > right && bx > right) || (ay < lo && by < lo) || (ay > hi && by > hi)) continue;
        const sx = bx - ax, sy = by - ay;
        const d = rx * sy - ry * sx;
        if (d === 0) continue;
        const t = ((ax - px) * sy - (ay - py) * sx) / d;
        const u = ((ax - px) * ry - (ay - py) * rx) / d;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
      }
    }
  }
}

const lineParts = (g) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : null);

/**
 * Keep only the features that belong to the area. Lines that run out of it
 * are cut at its outline: the part inside stays as the feature, the part
 * outside becomes a feature of its own with the property _outside: true, to
 * draw as context.
 */
export function clipToArea(fc, area) {
  const steps = clipSteps(fc, area);
  for (;;) { const { done, value } = steps.next(); if (done) return value; }
}
/** The features that belong to `area`, pausing as clipSteps does. */
export function* keepSteps(features, area) {
  const kept = [];
  let i = 0;
  for (const f of features) {
    if (++i % 100 === 0) yield;
    if (featureInArea(f, area)) kept.push(f);
  }
  return kept;
}

/**
 * The same, pausing (yield) every so many features, for the page to run in slices
 * (js/shared/pause.js, #972). fc.inArea: they're only what belongs to it already (keepSteps).
 */
export function* clipSteps(fc, area) {
  const features = [];
  let i = 0;
  for (const f of fc.features) {
    if (++i % 100 === 0) yield;
    if (!fc.inArea && !featureInArea(f, area)) continue;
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
