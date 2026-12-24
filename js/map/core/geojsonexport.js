// ☰ → Export data (GeoJSON): the map's layers and pins as one FeatureCollection,
// with the credits and licences of what's in it (#400), and without the app's
// own working values.

import { pluginCredits } from "../plugins/index.js";
import { pinsGeoJSON } from "./pins.js";
import { insideOnly } from "../../shared/area.js";

export const OSM_CREDIT = { name: "© OpenStreetMap contributors", licence: "ODbL 1.0", url: "https://www.openstreetmap.org/copyright" };

const OSM_TYPES = new Set(["node", "way", "relation"]);
// Drawing values of census dots (js/map/plugins/census/index.js): which zooms show each.
const WORKING = new Set(["lvs", "zf"]);

/**
 * A feature's properties without the app's working values: those starting
 * "_" ("_c", "_rank", "_outside"…), but not a plugin's own data, named
 * "_plugin.field" ("_sheet.c4", a sheet's column; "_transit.freq").
 */
export function exportProps(props = {}) {
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    if (WORKING.has(k) || (k.startsWith("_") && !k.includes("."))) continue;
    out[k] = v;
  }
  return out;
}

/**
 * The FeatureCollection to download.
 * @param {{ id: string, label: string, style?: object, geojson?: object }[]} layers  with their data
 * @param {object[]} pins
 */
export function exportGeoJSON(layers, pins = []) {
  const features = [];
  for (const l of layers) {
    for (const f of insideOnly(l.geojson || { features: [] }).features) features.push({ ...f, properties: { ...exportProps(f.properties), _layer: l.id, _label: l.label } });
  }
  for (const f of pinsGeoJSON(pins).features) features.push({ ...f, properties: { ...exportProps(f.properties), _layer: "pins" } });
  const credits = [];
  if (features.some((f) => OSM_TYPES.has(f.properties["@type"]))) credits.push(OSM_CREDIT);
  // (Every layer's, shown or not: they're all in the file.)
  for (const { group, names } of pluginCredits(layers.map((l) => ({ ...l, style: { ...l.style, visible: true } })))) {
    for (const { name, url } of names) credits.push({ name: `${group}: ${name}`, ...(url ? { url } : {}) });
  }
  return { type: "FeatureCollection", ...(credits.length ? { credits } : {}), features };
}
