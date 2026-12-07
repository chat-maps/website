// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.

import { openGob, matchTags, DEFAULT_GOB_URL } from "./gob/index.js";

let gobPromise = null;

// Open the archive once per session. This pins the session to one nightly
// build (one GUID); reopening picks up a newer one.
export function getGob() {
  if (!gobPromise) {
    gobPromise = openGob(DEFAULT_GOB_URL).catch((err) => {
      gobPromise = null;
      throw err;
    });
  }
  return gobPromise;
}

// Layer types: "rel" (relations only) or "nwr" (any).
export function layerFilter(layer) {
  return matchTags(layer.tags, layer.types === "rel" ? { types: ["relation"] } : {});
}

// Human-readable description of what a layer asks for.
export function describeQuery(layer, bbox) {
  const tags = Object.entries(layer.tags)
    .map(([k, v]) => (v === "*" ? k : `${k}=${Array.isArray(v) ? v.join("|") : v}`))
    .join(" ");
  const types = layer.types === "rel" ? "relations" : "nodes, ways, relations";
  const area = bbox ? `\nbbox ${bbox.map((x) => x.toFixed(4)).join(", ")}` : "";
  return `${types} with ${tags}${area}`;
}

/**
 * @returns {Promise<{ geojson: GeoJSON.FeatureCollection, stats: object }>}
 */
export async function fetchLayer(layer, bbox, { onProgress, signal } = {}) {
  const gob = await getGob();
  const fc = await gob.query({ bbox, filter: layerFilter(layer), onProgress, signal });
  const { stats, ...geojson } = fc;
  return { geojson, stats };
}
