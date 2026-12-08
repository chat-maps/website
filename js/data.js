// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.

import { openGob, matchTags, DEFAULT_GOB_URL, GobChangedError } from "./gob/index.js";
import { cacheStore } from "./tilestore.js";
import { loadTransit, matchRoute, middayWait, annotateRoutes } from "./transit.js";
import { houseNumbers } from "./pins.js";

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
// interval, the wait comes from the GTFS feed that has the route (`feeds`,
// js/transit.js); OSM's own interval tags aren't used.
export function layerFilter(layer, feeds = []) {
  const plain = {};
  const tests = [];
  for (const [k, v] of Object.entries(layer.tags)) {
    const m = typeof v === "string" && v.match(/^(<=|>=|<|>)(\d+(?:\.\d+)?)$/);
    if (m) tests.push([k, m[1], Number(m[2])]);
    else plain[k] = v;
  }
  const tagged = matchTags(plain, layer.types === "rel" ? { types: ["relation"] } : {});
  // layer.not: patterns whose features are left out, [{footway: ["sidewalk"]},
  // {highway: "footway", name: null}] (null: the tag is absent; "*": it's there).
  const not = (layer.not || []).map((p) => Object.entries(p).map(([k, v]) => [k, v === null ? null : new Set([].concat(v))]));
  const leftOut = (tags) => not.some((p) => p.every(([k, vs]) => (vs === null ? tags[k] === undefined : vs.has("*") ? tags[k] !== undefined : vs.has(tags[k]))));
  const match = not.length ? (tags, type, fid) => tagged(tags, type, fid) && !leftOut(tags) : tagged;
  if (!tests.length) return match;
  const cmp = { "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, ">": (a, b) => a > b };
  return (tags, type, fid) => match(tags, type, fid) && tests.every(([k, op, n]) => {
    const x = k === "interval" ? routeWait(tags, feeds) : parseFloat(tags[k]);
    return Number.isFinite(x) && cmp[op](x, n);
  });
}

/** Minutes between vehicles at weekday midday, from the GTFS feed that has the route
 * (Infinity if it doesn't run then); NaN if no feed has it. */
export function routeWait(tags, feeds = []) {
  const m = matchRoute(feeds, tags);
  return m ? middayWait(m) ?? Infinity : NaN;
}

// Human-readable description of what a layer asks for.
export function describeQuery(layer, bbox) {
  const tags = Object.entries(layer.tags)
    .map(([k, v]) => (v === "*" ? k : `${k}=${Array.isArray(v) ? v.join("|") : v}`))
    .join(" ");
  const not = (layer.not || []).map((p) => Object.entries(p).map(([k, v]) => (v === null ? `no ${k}` : `${k}=${[].concat(v).join("|")}`)).join(" ")).join("; ");
  const types = layer.types === "rel" ? "relations" : "nodes, ways, relations";
  const area = bbox ? `\nbbox ${bbox.map((x) => x.toFixed(4)).join(", ")}` : "";
  return `${types} with ${tags}${not ? `, not ${not}` : ""}${area}`;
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
// Apostrophes go without a space, so "McDonald's" reads as "mcdonalds".
const norm = (s) => ` ${String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/['’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * Features in the box whose name contains `name` as whole words ("ixpress",
 * "victoria park"), as tags for a layer showing them: the commonest kind of
 * matching feature (e.g. type=route route=bus) and their exact names. Null if
 * none match. `keep` filters the matches (e.g. to the area).
 */
export async function findNamed(name, bbox, { keep = () => true, signal } = {}) {
  await checkSize(bbox, "This area");
  const want = norm(name);
  const says = (v) => typeof v === "string" && norm(v).includes(want);
  const filter = (tags) => says(tags.name) || says(tags.brand);
  const { features } = await (await getGob()).query({ bbox, filter, signal });
  const hits = features.filter(keep);
  if (!hits.length) return null;
  // Buildings only when that's all they are: a McDonald's is a McDonald's
  // whether or not its building is mapped with it.
  const kindOf = (p) => {
    const keys = KIND_KEYS.filter((k) => p[k] !== undefined && k !== "building");
    return Object.fromEntries((keys.length ? keys : ["building"].filter((k) => p[k] !== undefined)).map((k) => [k, p[k]]));
  };
  const groups = new Map();
  for (const f of hits) {
    const key = JSON.stringify(kindOf(f.properties));
    groups.set(key, [...(groups.get(key) || []), f]);
  }
  const [key, group] = [...groups].sort((a, b) => b[1].length - a[1].length)[0];
  const relations = group.every((f) => f.properties["@type"] === "relation");
  const types = relations ? "rel" : "nwr";
  // A brand they all share: by brand, so every one of its places shows.
  const brands = new Set(group.map((f) => f.properties.brand));
  const [brand] = brands;
  // `features`: every match, of any kind (to pin one: js/pins.js namedPins).
  if (brands.size === 1 && says(brand)) return { tags: { ...JSON.parse(key), brand }, types, count: group.length, features: hits };
  const names = [...new Set(group.map((f) => f.properties.name).filter(Boolean))].sort();
  return { tags: { ...JSON.parse(key), name: names.length === 1 ? names[0] : names }, types, count: group.length, features: hits };
}

/** Features in the box with house number `number` ("35", "12b"), to find an address (js/pins.js). */
/**
 * Every named place in the box, for suggesting pins by name: not streets,
 * stops or crossings (highway=*, transit platforms), creeks or rail lines,
 * nor relations that group others (routes, boundaries). Relations (a campus,
 * a park in parts) are read from the box's own tiles only: fetching tiles
 * from all around to complete big outlines is slow, and a pin needs only
 * roughly where the place is.
 */
export async function namedFeatures(bbox, { keep = () => true, signal } = {}) {
  await checkSize(bbox, "This area");
  const filter = (t, type) => (typeof t.name === "string" || typeof t.brand === "string") && !t.highway && !(t.boundary && !["protected_area", "national_park"].includes(t.boundary)) && !["platform", "stop_position"].includes(t.public_transport) && !(type !== "node" && (t.waterway || t.railway)) && !(type === "relation" && GROUPS.has(t.type)) && !(type === "relation" && ["route", "boundary"].includes(t.type));
  const { features } = await (await getGob()).query({ bbox, filter, signal, maxExtraTiles: 0 });
  return features.filter(keep);
}

export async function findAddress(number, bbox, { keep = () => true, signal } = {}) {
  await checkSize(bbox, "This area");
  const filter = (tags) => tags["addr:housenumber"] !== undefined && houseNumbers(tags["addr:housenumber"]).includes(number);
  const { features } = await (await getGob()).query({ bbox, filter, signal });
  return features.filter(keep);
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
  if (layer.tags.type === "route") annotateRoutes(geojson.features, feeds);
  return { geojson, stats: { ...stats, gtfsFeeds: feeds.map((f) => f.id) } };
}

/**
 * Every feature that says what it is (`keep`) in a small box, for "what's
 * here?". Big areas need tiles beyond the box to close their outlines, so
 * the boundaries worth knowing (regions down to neighbourhoods) get
 * their own query and tile budget; time zones, provinces and the like are
 * left out, being costly and no help.
 */
// Relations that group others (all a line's routes, a lake's parts): their
// members say it better.
const GROUPS = new Set(["network", "route_master", "superroute", "site", "group", "timezone_master", "collection", "watershed"]);

export async function featuresIn(bbox, { keep, signal } = {}) {
  const gob = await getGob();
  const useful = (t) => t.boundary === "administrative" && +t.admin_level >= 6;
  const isBoundary = (tags, type) => type === "relation" && (tags.type === "boundary" || tags.boundary !== undefined);
  const [bounds, rest] = await Promise.all([
    gob.query({ bbox, filter: (tags, type) => isBoundary(tags, type) && useful(tags) && keep(tags), maxExtraTiles: 32, signal }),
    gob.query({ bbox, filter: (tags, type) => !isBoundary(tags, type) && !GROUPS.has(tags.type) && keep(tags), maxExtraTiles: 16, signal }),
  ]);
  // A boundary that couldn't be closed may cover anywhere: leave it out.
  // (Other areas are kept: the part around the click is usually whole.)
  return [...rest.features, ...bounds.features.filter((f) => !f.properties["@incomplete"])];
}
