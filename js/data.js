// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.
//
// The reader runs in a worker (js/gobworker.js): decoding a day's first
// tiles takes seconds, which would freeze the page. Queries name their test
// (js/filters.js) rather than pass a function, and get back only what
// matches. Where there are no workers (tests), it runs here.

import { openGob, DEFAULT_GOB_URL, GobChangedError } from "./gob/index.js";
import { cacheStore } from "./tilestore.js";
import { loadTransit, annotateRoutes } from "./transit.js";
import { annotatePistes } from "./pistes.js";
import { makeFilter, norm } from "./filters.js";
import { keepInArea } from "./area.js";
import { markArrivals, ARRIVAL_RADIUS } from "./lifts.js";

export { layerFilter, routeWait } from "./filters.js";

let gobPromise = null;
let reopen = false; // a newer nightly build went live: open it

// Open the archive once and keep it until a newer nightly build replaces it.
// Stored data from older builds is deleted then. The result: { info,
// tileCount(bbox), query({ bbox, filter: [name, ...args], area, onProgress,
// signal, maxExtraTiles }) }; with `area` (js/area.js), only the features
// in it come back.
export function getGob() {
  gobPromise ||= (typeof Worker === "undefined" ? openHere() : openWorker()).catch((err) => {
    gobPromise = null;
    throw err;
  });
  return gobPromise;
}

/**
 * Runs a query (`q` as for getGob().query). When a newer nightly build went
 * live meanwhile (the archive changed under us), opens the new one and runs
 * it again, once. Every query goes through here.
 */
async function query(q) {
  const opened = getGob();
  try {
    return await (await opened).query(q);
  } catch (err) {
    if (!(err instanceof GobChangedError)) throw err;
    // Reopen once, however many queries found out at the same time.
    if (gobPromise === opened) {
      gobPromise = null;
      reopen = true;
    }
    return (await getGob()).query(q);
  }
}

async function openHere() {
  const store = cacheStore();
  const gob = await openGob(DEFAULT_GOB_URL, { store });
  store?.prune(gob.info.guid).catch(() => {});
  return { info: gob.info, tileCount: async (bbox) => gob.tilesFor(bbox).length, query: async ({ filter, area, ...q }) => keepInArea(await gob.query({ ...q, filter: makeFilter(filter) }), area) };
}

let worker = null;
let nextId = 0;
const pending = new Map(); // id -> { resolve, reject, onProgress }

async function openWorker() {
  if (!worker) {
    worker = new Worker(new URL("./gobworker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data: m }) => {
      const p = pending.get(m.id);
      if (!p) return;
      if (m.progress) return p.onProgress?.(m.progress);
      pending.delete(m.id);
      if (!m.error) p.resolve(m.result);
      else p.reject(m.error.changed ? new GobChangedError() : Object.assign(new Error(m.error.message), { name: m.error.name }));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(`map data worker: ${e.message || "failed"}`));
      pending.clear();
    };
  }
  const call = (msg, { onProgress, signal } = {}) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const id = ++nextId;
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...msg });
    signal?.addEventListener("abort", () => {
      if (!pending.delete(id)) return;
      worker.postMessage({ id, op: "cancel" });
      reject(signal.reason);
    }, { once: true });
  });
  const info = await call({ op: "open", fresh: reopen });
  reopen = false;
  return {
    info,
    tileCount: (bbox) => call({ op: "tileCount", bbox }),
    query: ({ onProgress, signal, ...q }) => call({ op: "query", q }, { onProgress, signal }),
  };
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
  const n = await (await getGob()).tileCount(bbox);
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
  if ((await (await getGob()).tileCount(place.bbox)) > MAX_TILES) return null;
  const fc = await query({ bbox: place.bbox, filter: ["relation", id], onProgress, signal });
  const g = fc.features[0]?.geometry;
  return g && (g.type === "Polygon" || g.type === "MultiPolygon") ? g : null;
}

/**
 * @returns {Promise<{ geojson: GeoJSON.FeatureCollection, stats: object }>}
 */
// Keys that say what kind of thing a feature is, for grouping name matches.
const KIND_KEYS = ["type", "route", "public_transport", "highway", "railway", "waterway", "leisure", "amenity", "shop", "tourism", "landuse", "natural", "boundary", "historic", "man_made", "aeroway", "building"];

/**
 * Features in the box whose name contains `name` as whole words ("ixpress",
 * "victoria park"), as tags for a layer showing them: the commonest kind of
 * matching feature (e.g. type=route route=bus) and their exact names. Null if
 * none match. With `area`, only matches in it.
 */
export async function findNamed(name, bbox, { area = null, signal } = {}) {
  await checkSize(bbox, "This area");
  const want = norm(name);
  const says = (v) => typeof v === "string" && norm(v).includes(want);
  const { features: hits } = await query({ bbox, filter: ["name", name], area, signal });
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

/**
 * Every named place in the box, for suggesting pins by name: not streets,
 * stops or crossings (highway=*, transit platforms), creeks or rail lines,
 * nor relations that group others (routes, boundaries). Relations (a campus,
 * a park in parts) are read from the box's own tiles only: fetching tiles
 * from all around to complete big outlines is slow, and a pin needs only
 * roughly where the place is.
 */
export async function namedFeatures(bbox, { area = null, signal } = {}) {
  await checkSize(bbox, "This area");
  return (await query({ bbox, filter: ["named"], area, signal, maxExtraTiles: 0 })).features;
}

/** Features in the box with house number `number` ("35", "12b"), to find an address (js/pins.js). */
export async function findAddress(number, bbox, { area = null, signal } = {}) {
  await checkSize(bbox, "This area");
  return (await query({ bbox, filter: ["address", number], area, signal })).features;
}

export async function fetchLayer(layer, bbox, { onProgress, signal } = {}) {
  await checkSize(bbox, "This area");
  // Routes: timetables from the GTFS feeds covering the area, if any.
  const feeds = layer.tags.type === "route" ? await loadTransit(bbox).catch(() => []) : [];
  const { stats, ...geojson } = await query({ bbox, filter: ["layer", layer, feeds], onProgress, signal });
  if (layer.tags.type === "route") annotateRoutes(geojson.features, feeds);
  if (layer.tags["piste:type"] !== undefined) annotatePistes(geojson.features, bbox);
  // Lifts: which ends have a car park, bus stop or station by them, for base
  // lifts (js/lifts.js); looked for a little past the box, for lifts at its edge.
  let arrivals;
  if (layer.tags.aerialway !== undefined && geojson.features.length) {
    const pad = ARRIVAL_RADIUS / 100000;
    const near = await query({ bbox: [bbox[0] - pad * 1.5, bbox[1] - pad, bbox[2] + pad * 1.5, bbox[3] + pad], filter: ["arrivals"], signal, maxExtraTiles: 0 });
    markArrivals(geojson.features, near.features);
    arrivals = near.features.length;
  }
  return { geojson, stats: { ...stats, gtfsFeeds: feeds.map((f) => f.id), ...(arrivals !== undefined ? { arrivals } : {}) } };
}

/**
 * The ski areas (kind "winter_sports") or admin boundaries of `level`
 * (kind "admin") at a point, with whole outlines, for places to offer
 * (js/expand.js). Big outlines need many tiles beyond the point's.
 */
export async function containersAt([x, y], kind, level, { signal } = {}) {
  const r = 1e-4;
  const fc = await query({ bbox: [x - r, y - r, x + r, y + r], filter: ["containers", kind, level], maxExtraTiles: 64, signal });
  return fc.features.filter((f) => !f.properties["@incomplete"] && /Polygon/.test(f.geometry?.type || ""));
}

/** A place's admin level (its boundary relation's admin_level), or null. */
export async function adminLevelOf(place, { signal } = {}) {
  const m = /^r(\d+)$/.exec(place?.osm || "");
  if (!m) return null;
  const fc = await query({ bbox: place.bbox, filter: ["relation", Number(m[1])], signal });
  return fc.features[0]?.properties.admin_level ?? null;
}

/** How many map tiles a box needs, against MAX_TILES. */
export const tilesFor = async (bbox) => (await getGob()).tileCount(bbox);

/**
 * Every feature that says what it is in a small box, for "what's here?".
 * Big areas need tiles beyond the box to close their outlines, so the
 * boundaries worth knowing (regions down to neighbourhoods) get their own
 * query and tile budget; time zones, provinces and the like are left out,
 * being costly and no help.
 */
export async function featuresIn(bbox, { signal } = {}) {
  const [bounds, rest] = await Promise.all([
    query({ bbox, filter: ["hereBounds"], maxExtraTiles: 32, signal }),
    query({ bbox, filter: ["hereRest"], maxExtraTiles: 16, signal }),
  ]);
  // A boundary that couldn't be closed may cover anywhere: leave it out.
  // (Other areas are kept: the part around the click is usually whole.)
  return [...rest.features, ...bounds.features.filter((f) => !f.properties["@incomplete"])];
}
