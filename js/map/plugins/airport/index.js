// SPDX-License-Identifier: AGPL-3.0-only
// Military or civilian, for airports: "civilian airports in Canada", "airports coloured by
// military or civilian". Issue #1318.
//
//   military   tagged as one: military=airfield (or any military value), landuse=military on the
//              aerodrome, or aerodrome or aerodrome:type military (CFB Trenton, CFB Cold Lake)
//   civilian   none of those
//
// The tags are rare (25 of Canada's 1,923 airports and airfields), too rare for the automatic
// tag fields (js/map/plugins/tags) to offer.
const isAirport = (layer) => !layer.source && [].concat(layer.tags?.aeroway ?? []).includes("aerodrome");
const values = (v) => (typeof v === "string" ? v.split(";").map((x) => x.trim().toLowerCase()) : []);

/** Whether an airport's tags say it's military. */
export const isMilitary = (p) =>
  values(p.military).some((v) => v && v !== "no") || values(p.landuse).includes("military") ||
  values(p.aerodrome).includes("military") || values(p["aerodrome:type"]).includes("military");

const WHY = "military: tagged as one in OpenStreetMap (military=airfield, landuse=military, or aerodrome:type=military); civilian: not";

export default {
  id: "airport",
  name: "Military or civilian",
  appliesTo: isAirport,
  fields: {
    use: {
      label: "military or civilian", why: WHY, popup: "end", selfNamed: true,
      classes: [
        { value: "military", label: "military", color: "#4d7c0f" },
        { value: "civilian", label: "civilian", color: "#2563eb" },
      ],
      breakdown: true,
      breakdownWhy: WHY,
      colorBy: "colour by military or civilian",
      colorByWhy: "military olive, civilian blue",
    },
  },
  enrich(features, { set }) {
    for (const f of features) set(f, "use", isMilitary(f.properties) ? "military" : "civilian");
  },
};
