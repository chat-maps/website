// OpenFreeMap's Positron style drawn from Protomaps tiles: Positron's own
// layers (colors, widths, zooms, fonts, sprite), each pointed at the Protomaps
// layer and features that hold what it drew from OpenMapTiles. A layer this
// doesn't know (Positron changed) is left out.

const geom = (...types) => ["match", ["geometry-type"], types, true, false];
const POLY = geom("Polygon", "MultiPolygon");
const LINE = geom("LineString", "MultiLineString");
const POINT = geom("Point", "MultiPoint");
const kind = (...v) => ["match", ["get", "kind"], v, true, false];
const detail = (...v) => ["match", ["get", "kind_detail"], v, true, false];
const not = (e) => ["!", e];
const all = (...e) => ["all", ...e];
const TUNNEL = ["has", "is_tunnel"];
const BRIDGE = ["has", "is_bridge"];
const MOTORWAY = detail("motorway", "motorway_link");
const MAJOR = detail("trunk", "primary", "secondary", "tertiary", "trunk_link", "primary_link", "secondary_link", "tertiary_link");
const MINOR = kind("minor_road");
const PATH = kind("path");
const RAIL = kind("rail");
const TRANSIT = all(RAIL, detail("subway", "light_rail", "tram", "monorail", "funicular"));
const SERVICE_RAIL = all(RAIL, ["has", "service"]);
const ADMIN = ["to-number", ["get", "kind_detail"], 0];
const DISPUTED = ["any", kind("disputed"), ["==", ["get", "disputed"], true]];
// Shields: Protomaps' route number and network for OpenMapTiles' ref, ref_length and network.
const REF = ["to-string", ["get", "shield_text"]];
const REF_LENGTH = ["length", REF];
// Positron's shields are mostly on motorways down to secondaries.
const SHIELD = all(LINE, ["has", "shield_text"], ["<=", REF_LENGTH, 6], detail("motorway", "trunk", "primary", "secondary", "motorway_link", "trunk_link", "primary_link", "secondary_link"));
const NETWORK = ["coalesce", ["get", "network"], ""];
const US = ["==", ["slice", NETWORK, 0, 3], "US:"];
const US_INTERSTATE = ["==", NETWORK, "US:I"];
const US_HIGHWAY = ["==", NETWORK, "US:US"];
const LOCALITY = (...d) => all(kind("locality"), detail(...d));
const CAPITAL = ["==", ["get", "capital"], "yes"];
const COUNTRY_RANK = ["coalesce", ["get", "min_zoom"], 3];

// Positron layer id → [Protomaps layer, filter, layout changes, minimum zoom].
const LAYERS = {
  park: ["landuse", all(POLY, kind("park", "nature_reserve", "national_park", "protected_area"))],
  water: ["water", POLY],
  landcover_glacier: ["landcover", kind("glacier")],
  landuse_residential: ["landuse", all(POLY, kind("residential"))],
  landcover_wood: ["landuse", all(POLY, kind("wood", "forest"))],
  waterway: ["water", LINE],
  building: ["buildings", all(POLY, kind("building", "building_part")), null, 13], // OpenMapTiles' from z13
  tunnel_motorway_casing: ["roads", all(LINE, TUNNEL, MOTORWAY)],
  tunnel_motorway_inner: ["roads", all(LINE, TUNNEL, MOTORWAY)],
  "aeroway-taxiway": ["roads", all(LINE, kind("aeroway"), detail("taxiway"))],
  "aeroway-runway-casing": ["roads", all(LINE, kind("aeroway"), detail("runway"))],
  "aeroway-area": ["landuse", all(POLY, kind("runway", "taxiway"))],
  "aeroway-runway": ["roads", all(LINE, kind("aeroway"), detail("runway"))],
  road_area_pier: ["landuse", all(POLY, kind("pier"))],
  road_pier: ["landuse", all(LINE, kind("pier"))],
  highway_path: ["roads", all(LINE, PATH)],
  highway_minor: ["roads", all(LINE, MINOR)],
  highway_major_casing: ["roads", all(LINE, MAJOR)],
  highway_major_inner: ["roads", all(LINE, MAJOR)],
  highway_major_subtle: ["roads", all(LINE, MAJOR)],
  highway_motorway_casing: ["roads", all(LINE, MOTORWAY, not(TUNNEL), not(BRIDGE))],
  highway_motorway_inner: ["roads", all(LINE, MOTORWAY, not(TUNNEL), not(BRIDGE))],
  highway_motorway_subtle: ["roads", all(LINE, MOTORWAY)],
  railway_transit: ["roads", all(LINE, TRANSIT, not(TUNNEL))],
  railway_transit_dashline: ["roads", all(LINE, TRANSIT, not(TUNNEL))],
  railway_service: ["roads", all(LINE, SERVICE_RAIL)],
  railway_service_dashline: ["roads", all(LINE, SERVICE_RAIL)],
  railway: ["roads", all(LINE, RAIL, not(["has", "service"]), not(TRANSIT))],
  railway_dashline: ["roads", all(LINE, RAIL, not(["has", "service"]), not(TRANSIT))],
  highway_motorway_bridge_casing: ["roads", all(LINE, BRIDGE, MOTORWAY)],
  highway_motorway_bridge_inner: ["roads", all(LINE, BRIDGE, MOTORWAY)],
  boundary_3: ["boundaries", all([">=", ADMIN, 3], ["<=", ADMIN, 6], not(DISPUTED))],
  boundary_2: ["boundaries", all(kind("country"), not(DISPUTED))],
  boundary_disputed: ["boundaries", DISPUTED],
  waterway_line_label: ["water", all(LINE, ["has", "name"])],
  // OpenMapTiles' water names: seas, lakes and the like, not fountains or pools.
  water_name_point_label: ["water", all(POINT, ["has", "name"], kind("ocean", "sea", "bay", "strait", "lake", "water", "reservoir", "lagoon"), not(detail("basin", "fountain", "swimming_pool")))],
  "highway-name-path": ["roads", all(LINE, PATH)],
  "highway-name-minor": ["roads", all(LINE, MINOR)],
  "highway-name-major": ["roads", all(LINE, MAJOR)],
  "highway-shield-non-us": ["roads", all(SHIELD, not(US)), { "icon-image": ["concat", "road_", REF_LENGTH], "text-field": REF }],
  "highway-shield-us-interstate": ["roads", all(SHIELD, US_INTERSTATE), { "icon-image": ["concat", "us-interstate_", REF_LENGTH], "text-field": REF }],
  road_shield_us: ["roads", all(SHIELD, US, not(US_INTERSTATE)), { "icon-image": ["concat", ["case", US_HIGHWAY, "us-highway_", "us-state_"], REF_LENGTH], "text-field": REF }],
  airport: ["pois", all(kind("aerodrome"), ["has", "iata"])],
  // OpenMapTiles has suburbs from z11, neighbourhoods from z14.
  label_other: ["places", all(["any", kind("neighbourhood", "macrohood"), all(kind("locality"), not(detail("city", "town", "village")))], ["any", detail("suburb", "quarter", "borough", "hamlet", "isolated_dwelling", "locality"), [">=", ["zoom"], 14]])],
  label_village: ["places", LOCALITY("village")],
  label_town: ["places", LOCALITY("town")],
  label_state: ["places", kind("region")],
  label_city: ["places", all(LOCALITY("city"), not(CAPITAL))],
  label_city_capital: ["places", all(LOCALITY("city"), CAPITAL)],
  label_country_1: ["places", all(kind("country"), ["<", COUNTRY_RANK, 2])],
  label_country_2: ["places", all(kind("country"), [">=", COUNTRY_RANK, 2], ["<", COUNTRY_RANK, 3])],
  label_country_3: ["places", all(kind("country"), [">=", COUNTRY_RANK, 3])],
};
// OpenMapTiles' name_en falls back to name; Protomaps' name:en is the same idea.
const NAME = ["coalesce", ["get", "name:en"], ["get", "name"]];

export function positronOnProtomaps(positron, url, attribution) {
  const layers = [];
  for (const l of positron.layers) {
    if (l.type === "background") { layers.push(l); continue; }
    const to = LAYERS[l.id];
    if (!to) continue;
    const [sourceLayer, filter, layout = {}, minzoom] = to;
    const out = { ...l, source: "protomaps", "source-layer": sourceLayer, filter };
    if (minzoom) out.minzoom = Math.max(l.minzoom ?? 0, minzoom);
    if (l.layout || layout) {
      out.layout = { ...l.layout, ...layout };
      if (JSON.stringify(out.layout["text-field"] ?? "").includes("name")) out.layout["text-field"] = NAME;
      if (sourceLayer === "places") out.layout["symbol-sort-key"] = ["coalesce", ["get", "sort_key"], ["get", "min_zoom"], 0];
    }
    layers.push(out);
  }
  return { ...positron, sources: { protomaps: { type: "vector", url, attribution } }, layers };
}
