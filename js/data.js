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

// Bigger areas mean hundreds of MB of map data: refuse them with a clear message.
export const MAX_TILES = 150;

async function checkSize(bbox, what) {
  const n = (await getGob()).tilesFor(bbox).length;
  if (n > MAX_TILES) {
    throw new Error(`${what} is too large to load (${n} map tiles, the limit is ${MAX_TILES}). Zoom in, or pick a smaller place.`);
  }
}

/**
 * The outline of a place from the place index: its OSM boundary relation's
 * (Multi)Polygon, or null when it has none ("n…" places), it's too large, or
 * it can't be assembled. Callers fall back to the place's box.
 */
export async function fetchOutline(place, { onProgress, signal } = {}) {
  const m = /^r(\d+)$/.exec(place.osm || "");
  if (!m) return null;
  const id = Number(m[1]);
  const gob = await getGob();
  if (gob.tilesFor(place.bbox).length > MAX_TILES) return null;
  const fc = await gob.query({ bbox: place.bbox, filter: (_tags, type, fid) => type === "relation" && fid === id, onProgress, signal });
  const g = fc.features[0]?.geometry;
  return g && (g.type === "Polygon" || g.type === "MultiPolygon") ? g : null;
}

/**
 * @returns {Promise<{ geojson: GeoJSON.FeatureCollection, stats: object }>}
 */
// Keys that say what kind of thing a feature is, for grouping name matches.
const KIND_KEYS = ["type", "route", "public_transport", "highway", "railway", "waterway", "leisure", "amenity", "shop", "tourism", "landuse", "natural", "boundary", "historic", "man_made", "aeroway", "building"];
const norm = (s) => ` ${String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * Features in the box whose name contains `name` as whole words ("ixpress",
 * "victoria park"), as tags for a layer showing them: the commonest kind of
 * matching feature (e.g. type=route route=bus) and their exact names. Null if
 * none match. `keep` filters the matches (e.g. to the area).
 */
export async function findNamed(name, bbox, { keep = () => true, signal } = {}) {
  await checkSize(bbox, "This area");
  const want = norm(name);
  const filter = (tags) => typeof tags.name === "string" && norm(tags.name).includes(want);
  const { features } = await (await getGob()).query({ bbox, filter, signal });
  const hits = features.filter(keep);
  if (!hits.length) return null;
  const kindOf = (p) => Object.fromEntries(KIND_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
  const groups = new Map();
  for (const f of hits) {
    const key = JSON.stringify(kindOf(f.properties));
    groups.set(key, [...(groups.get(key) || []), f]);
  }
  const [key, group] = [...groups].sort((a, b) => b[1].length - a[1].length)[0];
  const names = [...new Set(group.map((f) => f.properties.name))].sort();
  const relations = group.every((f) => f.properties["@type"] === "relation");
  return { tags: { ...JSON.parse(key), name: names.length === 1 ? names[0] : names }, types: relations ? "rel" : "nwr", count: group.length };
}

export async function fetchLayer(layer, bbox, { onProgress, signal } = {}) {
  await checkSize(bbox, "This area");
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
