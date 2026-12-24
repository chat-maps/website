// For tests: features through a layer's plugins, as js/map/core/data.js fetchLayer
// runs them (no OSM queries of their own, no heights).
import { enrichLayer } from "../js/map/plugins/index.js";

export const SKI_RUNS = { tags: { "piste:type": "downhill" } };
export const LIFTS = { tags: { aerialway: "*" } };

/** The features, with the plugins' facts, and the fields they add. */
export async function throughPlugins(features, layer, bbox = [6.7, 46.2, 6.9, 46.3]) {
  const r = await enrichLayer(features, layer, { bbox, osm: async () => [] });
  return { features: r.features, fields: r.fields };
}

/** A feature's popup rows ({ label: html }) on a layer of `layer`, its facts added first. */
export async function popupRows(props, layer) {
  const { summarize } = await import("../js/map/core/featureinfo.js");
  const f = { type: "Feature", properties: { ...props }, geometry: { type: "LineString", coordinates: [[6.8, 46.25], [6.8, 46.26]] } };
  const { fields } = await throughPlugins([f], layer);
  return Object.fromEntries(summarize(f.properties, { fields }).rows.map(([k, v]) => [k, v]));
}
