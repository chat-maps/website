// SPDX-License-Identifier: AGPL-3.0-only
// What a layer's features take to the map: only the properties its styles read.
// MapLibre copies every property to its worker and into its tiles, and a layer's
// features carry all their tags (a bus route's pieces: 31 MB of properties for
// 1 MB of geometry). Hovering or clicking one (js/main.js featureAt) finds the
// feature with all its properties again, in the layer's data, by its OSM ID.
// Pure functions, no DOM.

// Every property a style or a filter reads ("get" and "has" expressions, in js/main.js
// and js/map/core/zoom.js). test/mapdata.test.mjs fails if one is read that isn't here.
export const MAP_KEYS = new Set([
  "@id", "@type",
  "_c", "_colour", "_op", "_size", "_dir", "_from", "_hidden", "_joined", "_kind", "_lcolor", "_lv", "_n", "_outside", "_rank", "_ref", "_slot", "_standin", "_text", "_to", "_w", "_widen", "_z",
  "colour", "label", "n", "name", "picked", "row",
]);

// Which feature, in a layer's data, one drawn stands for.
const keyOf = (p) => `${p["@type"]}/${p["@id"]}${p._outside ? " outside" : ""}`;
const hasRef = (p) => p?.["@type"] !== undefined && p["@id"] !== undefined;

/** A FeatureCollection for the map: each feature with only MAP_KEYS. One
 *  without an OSM ID keeps everything (nothing could find it again). */
export function forMap(fc) {
  // (Once per properties object: side-by-side pieces share theirs, js/map/core/bundle.js.)
  const trimmed = new Map();
  return {
    type: "FeatureCollection",
    features: fc.features.map((f) => {
      const p = f.properties;
      if (!hasRef(p)) return f;
      let kept = trimmed.get(p);
      if (!kept) {
        kept = {};
        for (const k in p) if (MAP_KEYS.has(k)) kept[k] = p[k];
        trimmed.set(p, kept);
      }
      return { ...f, properties: kept };
    }),
  };
}

const byKey = new WeakMap();
/** The properties, in full, of the feature in `fc` that a drawn one's
 *  (forMap's) stand for; the drawn ones if there's none. */
export function fullProperties(fc, drawn) {
  if (!fc || !hasRef(drawn)) return drawn;
  if (!byKey.has(fc)) {
    const m = new Map();
    for (const f of fc.features) if (hasRef(f.properties) && !m.has(keyOf(f.properties))) m.set(keyOf(f.properties), f.properties);
    byKey.set(fc, m);
  }
  return byKey.get(fc).get(keyOf(drawn)) || drawn;
}
