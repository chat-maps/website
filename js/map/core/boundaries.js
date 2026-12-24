// Places' outlines from the boundary file (issue #67), read by data-places
// (its src/boundaries.js; it builds the file too): boundaryOf(osm), a place's
// feature with its outline and what's around it (parents, children and
// neighbours, as summaries: { osm, name, kind, bbox, centre }; sets), and
// parentsOf(osm), its parents' summaries. The tiles
// (js/map/core/data.js fetchOutline) are the fallback. What's here is the app's:
// what to offer when routes run past an area's edge.

import { BOUNDARIES, boundaryOf as boundaryOfFile, parentsOf as parentsOfFile, neighboursOf as neighboursOfFile } from "../../lib/data-places.js";
import { withRangeFetch } from "./rangefetch.js";
import { CUT } from "./cut.js";

export { BOUNDARIES };
// (Each read at its own address, so they come at once: js/map/core/rangefetch.js. From a
// region's cut, js/map/core/cut.js, its boundaries.)
const using = (opts = {}) => withRangeFetch(CUT && !opts.base ? { ...opts, base: `${CUT}/boundaries/` } : opts);
export const boundaryOf = (osm, opts) => boundaryOfFile(osm, using(opts));
export const parentsOf = (osm, opts) => parentsOfFile(osm, using(opts));
const neighboursOf = (osm, opts) => neighboursOfFile(osm, using(opts));

// A (Multi)Polygon's box.
function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const poly of g.type === "Polygon" ? [g.coordinates] : g.coordinates) {
    for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  }
  return [w, s, e, n];
}

/**
 * The places next to the area's (same admin level, sharing a stretch of
 * border), not in it, with their outlines: what to offer when routes run on
 * past its edge (js/map/core/expand.js). Null when the boundary file hasn't got
 * every place of the area (a place known only as a point): callers then
 * look places up as before. Throws when the file can't be read.
 * @returns {Promise<{ osm, name, kind: "admin", bbox, area, geometry }[] | null>}
 */
export async function neighbourCandidates(places, opts = {}) {
  const have = new Set(places.map((p) => p.osm));
  const each = await Promise.all(places.map((p) => neighboursOf(p.osm, opts)));
  if (each.some((n) => !n)) return null;
  // Their outlines, once each.
  const ids = [...new Set(each.flat().map((n) => n.osm))].filter((id) => !have.has(id));
  const found = await Promise.all(ids.map((id) => boundaryOf(id, opts)));
  return found
    .filter((f) => /Polygon/.test(f?.geometry?.type || ""))
    .map((f) => {
      const bbox = boxOf(f.geometry);
      return { osm: f.properties.osm, name: f.properties.name_en || f.properties.name, kind: "admin", bbox, area: (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]), geometry: f.geometry };
    });
}
