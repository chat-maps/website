// SPDX-License-Identifier: AGPL-3.0-only
// How big each thing is: an area's hectares, a line's kilometres, measured
// from its whole shape (js/core/measure.js), as number fields, so a layer can
// show only the ones over or under a size ("wetlands over 10 ha", "trails
// longer than 5 km"). Issue #239.
//
// Measured when the layer is read, before it's cut to the map's area: a
// lake half in the area is as big as all of it. A thing in pieces (a way cut
// at a tile's edge) counts once, whole. In goblin mode a shape may be its
// coarse outline, so the size is near, not exact.

import { geometryArea, geometryLength, formatArea, formatLength } from "../../core/measure.js";

const WHY = "measured from its shape in OpenStreetMap";
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

export default {
  id: "size",
  name: "Size",
  // Any OpenStreetMap layer: a layer of points has no sizes, and a filter
  // isn't offered on a number no feature has (js/main.js filterCards).
  appliesTo: (layer) => !!layer?.tags,
  fields: {
    area: { label: "area (ha)", why: WHY, popup: false, type: "number", format: (v) => formatArea(v * 10000) },
    length: { label: "length (km)", why: WHY, popup: false, type: "number", format: (v) => formatLength(v * 1000) },
  },
  enrich(features, { set }) {
    const byRef = new Map();
    for (const f of features) {
      const k = ref(f);
      if (!byRef.has(k)) byRef.set(k, []);
      byRef.get(k).push(f);
    }
    for (const parts of byRef.values()) {
      const area = parts.reduce((m, f) => m + geometryArea(f.geometry), 0);
      const length = area ? 0 : parts.reduce((m, f) => m + geometryLength(f.geometry), 0);
      for (const f of parts) {
        set(f, "area", area ? area / 10000 : undefined);
        set(f, "length", length ? length / 1000 : undefined);
      }
    }
  },
};
