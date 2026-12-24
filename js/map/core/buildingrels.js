// SPDX-License-Identifier: AGPL-3.0-only
// A building relation (type=building: an outline and its parts, The Bay Centre)
// comes from the data as its members' lines. On a layer of areas that one line
// made the whole layer "areas behind lines" (js/map/core/labels.js backdropAreas):
// every mall filled, unbordered and unlabelled. Its outline is an area: the
// biggest closed ring of its lines. And where the layer has that outline's way too,
// with the same name (OSM tags both), the relation is the same thing twice: dropped.

import { labelText } from "./labels.js";

const closed = (l) => l.length >= 4 && l[0][0] === l.at(-1)[0] && l[0][1] === l.at(-1)[1];
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };
const bboxOf = (rings) => rings.flat().reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const polyRings = (g) => (g?.type === "Polygon" ? g.coordinates : g?.type === "MultiPolygon" ? g.coordinates.flat() : null);

/** A layer's features, its building relations' lines made their outline (and those with their outline's way too, dropped). */
export function buildingOutlines(features) {
  const isBuildingRel = (f) => f.properties?.["@type"] === "relation" && f.properties.type === "building";
  if (!features.some(isBuildingRel)) return features;
  const areas = features.filter((f) => !isBuildingRel(f) && polyRings(f.geometry));
  const out = [];
  for (const f of features) {
    if (!isBuildingRel(f)) { out.push(f); continue; }
    const g = f.geometry;
    const lines = g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : null;
    const rings = lines?.filter(closed);
    let shape = g;
    if (rings?.length) shape = { type: "Polygon", coordinates: [rings.reduce((a, b) => (ringArea(b) > ringArea(a) ? b : a))] };
    const rs = polyRings(shape);
    if (rs) {
      const name = labelText(f.properties), box = bboxOf(rs);
      if (name && areas.some((a) => labelText(a.properties) === name && overlaps(bboxOf(polyRings(a.geometry)), box))) continue;
    }
    out.push(shape === g ? f : { ...f, geometry: shape });
  }
  return out;
}
