// SPDX-License-Identifier: AGPL-3.0-only
// How big each thing is: an area's km², a line's kilometres, as number
// fields, so a layer can show only the ones over or under a size ("wetlands
// over 2 km²", "trails longer than 5 km"). Issue #239; km², not hectares, #1065.
//
// The sizes are the ones the panel shows (js/shared/measure.js): a thing cut
// at the area's outline counts whole, and a line OSM has in pieces (a trail
// in several ways, js/map/core/joined.js) by the whole's length, so its pieces
// pass or fail together. They're measured before the filters run (js/main.js
// refilter). In goblin mode a shape may be its coarse outline, so the size
// is near, not exact.

import { formatArea, formatLength } from "../../../shared/measure.js";

const WHY = "measured from its shape in OpenStreetMap";
const km2 = (p) => (p?._area ? p._area / 1e6 : null);
// An area as the chat may say it, each in km² ("over 50 ha", "under 5,000 m²", "10 acres").
const AREA_UNITS = { "km²": 1, km2: 1, "sq km": 1, "square km": 1, "square kilometres": 1, "square kilometers": 1, ha: 0.01, hectare: 0.01, hectares: 0.01, acre: 0.00404686, acres: 0.00404686, "m²": 1e-6, m2: 1e-6, "square metres": 1e-6, "square meters": 1e-6, "sq mi": 2.58999, "square miles": 2.58999, "square mile": 2.58999 };
const km = (p) => { const m = Math.max(p?._wholeLength || 0, p?._length || 0); return m ? m / 1000 : null; };

export default {
  id: "size",
  name: "Size",
  // Any OpenStreetMap layer: a filter isn't offered on a number none of its
  // things has (a points layer's area: js/main.js filterSection).
  appliesTo: (layer) => !!layer?.tags,
  fields: {
    area: { label: "area (km²)", why: WHY, popup: false, type: "number", value: km2, measured: true, units: AREA_UNITS, format: (v) => formatArea(v * 1e6) },
    length: { label: "length (km)", why: WHY, popup: false, type: "number", value: km, measured: true, format: (v) => formatLength(v * 1000) },
  },
  enrich() {},
};
