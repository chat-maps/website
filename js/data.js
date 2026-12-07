// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.

import { openGob, matchTags, DEFAULT_GOB_URL, GobChangedError } from "./gob/index.js";
import { cacheStore } from "./tilestore.js";

let gobPromise = null;
const store = cacheStore();

// Open the archive once and keep it until a newer nightly build replaces it.
// Stored data from older builds is deleted then.
export function getGob() {
  if (!gobPromise) {
    gobPromise = openGob(DEFAULT_GOB_URL, { store }).then(
      (gob) => {
        store?.prune(gob.info.guid).catch(() => {});
        return gob;
      },
      (err) => {
        gobPromise = null;
        throw err;
      },
    );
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
  const query = async () => (await getGob()).query({ bbox, filter: layerFilter(layer), onProgress, signal });
  let fc;
  try {
    fc = await query();
  } catch (err) {
    if (!(err instanceof GobChangedError)) throw err;
    gobPromise = null; // a new nightly build went live: reopen and retry once
    fc = await query();
  }
  const { stats, ...geojson } = fc;
  return { geojson, stats };
}
