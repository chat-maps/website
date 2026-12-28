// A result's lines and areas too small to see zoomed out (a dam, a weir): each also a dot, at
// its box's middle, up to the zoom it's PIXELS across from (#1284). Its row's properties, so a
// dot is coloured and clicked as its shape is. Lines of one colour that join (a railway, in OSM a
// way for each bridge) are seen as one: one dot between them, while all of it's too small.
import { metresPerPixel } from "../map/core/coarse.js";

export const PIXELS = 6;

/** The dots of a FeatureCollection's features that aren't points: a Point each, with `_z`, the
 * zoom its shape is PIXELS across from (a dot below it). Of lines that join: the longest's, by
 * how far across they are together. */
export function tinyDots(fc) {
  const all = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g || g.type === "Point" || g.type === "MultiPoint" || !g.coordinates && !g.geometries) continue;
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const add = (c) => { if (typeof c[0] === "number") { if (c[0] < b[0]) b[0] = c[0]; if (c[0] > b[2]) b[2] = c[0]; if (c[1] < b[1]) b[1] = c[1]; if (c[1] > b[3]) b[3] = c[1]; } else c.forEach(add); };
    const each = (g) => (g.type === "GeometryCollection" ? g.geometries.forEach(each) : add(g.coordinates));
    each(g);
    if (b[0] <= b[2]) all.push({ f, b, z: zoomOf(b) });
  }
  const out = [];
  for (const { f, b, z } of joined(all)) {
    if (z > 0) out.push({ type: "Feature", properties: { ...f.properties, _z: z }, geometry: { type: "Point", coordinates: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] } });
  }
  return { type: "FeatureCollection", features: out };
}

// The zoom a box is PIXELS of metresPerPixel's across from. (A point-sized one: never.)
function zoomOf([w, s, e, n]) {
  const lat = (s + n) / 2, metres = Math.max((e - w) * 111320 * Math.cos((lat * Math.PI) / 180), (n - s) * 110540);
  return metres > 0 ? Math.log2((PIXELS * metresPerPixel(0, lat)) / metres) : 24;
}

// Those of them to be dots: all but the lines that join a longer one, an end of either a point
// of the other's; and the longest, with the zoom of them all together.
function joined(all) {
  const linesOf = ({ f: { geometry: g } }) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : []);
  // (No line that would be a dot: nothing to join.)
  if (!all.some((a) => a.z > 0 && linesOf(a).length)) return all;
  const of = all.map((_, i) => i), top = (i) => { while (of[i] !== i) i = of[i] = of[of[i]]; return i; };
  // Each end: by its colour and lon, its lats and whose. (A number is found sooner than a text.)
  const ends = new Map();
  all.forEach((a, i) => {
    const colour = a.f.properties._colour;
    for (const l of linesOf(a)) {
      if (!l.length) continue;
      if (!ends.has(colour)) ends.set(colour, new Map());
      const by = ends.get(colour);
      for (const [x, y] of [l[0], l[l.length - 1]]) by.has(x) ? by.get(x).push(y, i) : by.set(x, [y, i]);
    }
  });
  all.forEach((a, i) => {
    const by = ends.get(a.f.properties._colour);
    for (const l of linesOf(a)) for (const [x, y] of l) {
      const at = by.get(x);
      if (at) for (let k = 0; k < at.length; k += 2) if (at[k] === y) of[top(at[k + 1])] = top(i);
    }
  });
  const groups = new Map();
  all.forEach((a, i) => {
    const t = top(i), g = groups.get(t);
    if (!g) return groups.set(t, { longest: a, b: [...a.b] });
    if (a.z < g.longest.z) g.longest = a;
    g.b = [Math.min(g.b[0], a.b[0]), Math.min(g.b[1], a.b[1]), Math.max(g.b[2], a.b[2]), Math.max(g.b[3], a.b[3])];
  });
  return [...groups.values()].map(({ longest, b }) => ({ ...longest, z: zoomOf(b) }));
}
