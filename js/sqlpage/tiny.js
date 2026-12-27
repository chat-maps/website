// A result's lines and areas too small to see zoomed out (a dam, a weir): each also a dot, at
// its box's middle, up to the zoom it's PIXELS across from (#1284). Its row's properties, so a
// dot is coloured and clicked as its shape is.
import { metresPerPixel } from "../map/core/coarse.js";

export const PIXELS = 6;

/** The dots of a FeatureCollection's features that aren't points: a Point each, with `_z`, the
 * zoom its shape is PIXELS across from (a dot below it). */
export function tinyDots(fc) {
  const out = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g || g.type === "Point" || g.type === "MultiPoint" || !g.coordinates && !g.geometries) continue;
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    const add = (c) => { if (typeof c[0] === "number") { if (c[0] < w) w = c[0]; if (c[0] > e) e = c[0]; if (c[1] < s) s = c[1]; if (c[1] > n) n = c[1]; } else c.forEach(add); };
    const each = (g) => (g.type === "GeometryCollection" ? g.geometries.forEach(each) : add(g.coordinates));
    each(g);
    if (!(w <= e)) continue;
    const lat = (s + n) / 2, cos = Math.cos((lat * Math.PI) / 180);
    const metres = Math.max((e - w) * 111320 * cos, (n - s) * 110540);
    // (Its zoom: where it's PIXELS of metresPerPixel's across. A point-sized one: never not a dot.)
    const z = metres > 0 ? Math.log2((PIXELS * metresPerPixel(0, lat)) / metres) : 24;
    if (z <= 0) continue;
    out.push({ type: "Feature", properties: { ...f.properties, _z: z }, geometry: { type: "Point", coordinates: [(w + e) / 2, lat] } });
  }
  return { type: "FeatureCollection", features: out };
}
