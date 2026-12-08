// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.

import { openGob, matchTags, DEFAULT_GOB_URL, GobChangedError } from "./gob/index.js";
import { cacheStore } from "./tilestore.js";
import { loadTransit, matchRoute, middayWait, annotateRoutes } from "./transit.js";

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
// A tag value like "<=15" compares numbers instead of matching text. For
// interval, the wait comes from a GTFS feed when one has the route (`feeds`,
// js/transit.js), else from the route's OSM tags.
export function layerFilter(layer, feeds = []) {
  const plain = {};
  const tests = [];
  for (const [k, v] of Object.entries(layer.tags)) {
    const m = typeof v === "string" && v.match(/^(<=|>=|<|>)(\d+(?:\.\d+)?)$/);
    if (m) tests.push([k, m[1], Number(m[2])]);
    else plain[k] = v;
  }
  const match = matchTags(plain, layer.types === "rel" ? { types: ["relation"] } : {});
  if (!tests.length) return match;
  const cmp = { "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, ">": (a, b) => a > b };
  return (tags, type, fid) => match(tags, type, fid) && tests.every(([k, op, n]) => {
    const x = k === "interval" ? routeWait(tags, feeds) : parseFloat(tags[k]);
    return Number.isFinite(x) && cmp[op](x, n);
  });
}

// Minutes from "15", "00:41" or "01:00" (hh:mm).
const minutes = (s) => {
  const m = String(s).trim().match(/^(\d+)(?::(\d+))?(?::\d+)?$/);
  return !m ? NaN : m[2] === undefined ? Number(m[1]) : Number(m[1]) * 60 + Number(m[2]);
};

/** The shortest wait between vehicles on a route at any time, in minutes: from interval and
 * interval:conditional ("15 @ (Mo-Fr 06:50-18:45); 60 @ PH"). NaN if the route doesn't say. */
export function bestInterval(tags) {
  const all = [minutes(tags.interval ?? "")];
  for (const part of String(tags["interval:conditional"] ?? "").split(";")) all.push(minutes(part.split("@")[0]));
  const ok = all.filter(Number.isFinite);
  return ok.length ? Math.min(...ok) : NaN;
}

/** Minutes between vehicles: weekday midday from GTFS when a feed has the route (Infinity
 * if it doesn't run then), else the best from OSM's tags (NaN if they don't say). */
export function routeWait(tags, feeds = []) {
  const m = matchRoute(feeds, tags);
  return m ? middayWait(m) ?? Infinity : bestInterval(tags);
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
  // Routes: timetables from the GTFS feeds covering the area, if any.
  const feeds = layer.tags.type === "route" ? await loadTransit(bbox).catch(() => []) : [];
  const query = async () => (await getGob()).query({ bbox, filter: layerFilter(layer, feeds), onProgress, signal });
  let fc;
  try {
    fc = await query();
  } catch (err) {
    if (!(err instanceof GobChangedError)) throw err;
    gobPromise = null; // a new nightly build went live: reopen and retry once
    fc = await query();
  }
  const { stats, ...geojson } = fc;
  if (layer.tags.type === "route") annotateRoutes(geojson.features, feeds, bestInterval);
  return { geojson, stats: { ...stats, gtfsFeeds: feeds.map((f) => f.id) } };
}
