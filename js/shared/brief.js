// SPDX-License-Identifier: AGPL-3.0-only
// Features in brief, for a lookup that needs only each one's point and a few of its tags
// (what's inside each park: Ontario's 199,000 things, #959). Whole, the page took most of a
// second to receive them from the worker, all at once: every tag and outline. In brief:
// numbers in arrays, handed over rather than copied, and each different set of tags once.

/** A point standing for a thing: a point's own, else the middle of its outline's corners. */
export function pointFor(g) {
  if (!g) return null;
  if (g.type === "Point") return g.coordinates;
  const ring = g.type === "Polygon" ? g.coordinates[0] : g.type === "MultiPolygon" ? g.coordinates[0][0] : g.type === "LineString" ? g.coordinates : g.type === "MultiPoint" ? g.coordinates : null;
  if (!ring?.length) return null;
  const pts = g.type === "Polygon" || g.type === "MultiPolygon" ? ring.slice(0, -1) : ring;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

const TYPES = ["node", "way", "relation"];

/** These features with a point (others left out), only their `keys` tags: { n, ids, types, points, tags, tag }. */
export function toBrief(features, keys) {
  const ids = new Float64Array(features.length), types = new Uint8Array(features.length), points = new Float64Array(features.length * 2), tag = new Uint32Array(features.length);
  const tags = [], at = new Map(); // a set of tags -> its place in tags
  let n = 0;
  for (const f of features) {
    const pt = pointFor(f.geometry);
    if (!pt) continue;
    const own = keys.map((k) => f.properties[k] ?? null), key = JSON.stringify(own);
    if (!at.has(key)) { at.set(key, tags.length); tags.push(Object.fromEntries(keys.map((k, i) => [k, own[i]]).filter(([, v]) => v !== null))); }
    ids[n] = f.properties["@id"];
    types[n] = TYPES.indexOf(f.properties["@type"]);
    points[2 * n] = pt[0];
    points[2 * n + 1] = pt[1];
    tag[n++] = at.get(key);
  }
  return { n, ids, types, points, tags, tag };
}
/** What postMessage can hand over, not copy. */
export const briefBuffers = (b) => [b.ids.buffer, b.types.buffer, b.points.buffer, b.tag.buffer];

/** As features again: points, with those tags. */
export function fromBrief({ n, ids, types, points, tags, tag }) {
  return Array.from({ length: n }, (_, i) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [points[2 * i], points[2 * i + 1]] },
    properties: { "@type": TYPES[types[i]], "@id": ids[i], ...tags[tag[i]] },
  }));
}
