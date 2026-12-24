// SPDX-License-Identifier: AGPL-3.0-only
// How big each thing is: an area's hectares, a line's kilometres, as number
// fields, so a layer can show only the ones over or under a size ("wetlands
// over 10 ha", "trails longer than 5 km"). Issue #239.
//
// The sizes are the ones the panel shows (js/shared/measure.js): a thing cut
// at the area's outline counts whole, and a line OSM has in pieces (a trail
// in several ways, js/map/core/joined.js) by the whole's length, so its pieces
// pass or fail together. They're measured before the filters run (js/main.js
// refilter). In goblin mode a shape may be its coarse outline, so the size
// is near, not exact.

import { formatArea, formatLength } from "../../../shared/measure.js";

const WHY = "measured from its shape in OpenStreetMap";
const ha = (p) => (p?._area ? p._area / 10000 : null);
const km = (p) => { const m = Math.max(p?._wholeLength || 0, p?._length || 0); return m ? m / 1000 : null; };

export default {
  id: "size",
  name: "Size",
  // Any OpenStreetMap layer: a filter isn't offered on a number none of its
  // things has (a points layer's area: js/main.js filterSection).
  appliesTo: (layer) => !!layer?.tags,
  fields: {
    area: { label: "area (ha)", why: WHY, popup: false, type: "number", value: ha, measured: true, format: (v) => formatArea(v * 10000) },
    length: { label: "length (km)", why: WHY, popup: false, type: "number", value: km, measured: true, format: (v) => formatLength(v * 1000) },
  },
  enrich() {},
};
