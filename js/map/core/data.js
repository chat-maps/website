// Map spec layer -> features. The app's only bridge to the data source:
// it uses the GOB reader (js/gob/) through its public interface alone.
//
// The reader runs in a worker (js/map/core/gobworker.js): decoding a day's first
// tiles takes seconds, which would freeze the page. Queries name their test
// (js/shared/filters.js) rather than pass a function, and get back only what
// matches. Where there are no workers (tests), it runs here.

import { FROM } from "../../pages/provenance.js";
import { openGob, DEFAULT_GOB_URL, GobChangedError } from "../../gob/index.js";
import { openGoblin, shapesAnswer } from "../../goblin/index.js";
import { openLatest } from "../../goblin/latest.js";
import { hintsOf } from "../../goblin/themes.js";
import { planned, plannedBy, sized } from "../../goblin/plan.js";
import { cacheStore } from "./tilestore.js";
import { enrichLayer, looksUp, virtualKeys, pluginsFor, placesOfKind, placesLike, sourcePlugin, describeSource } from "../plugins/index.js";
import { mallPhrase } from "../plugins/within/index.js";
import { fromBrief } from "../../shared/brief.js";
import { inSlices, joinParts } from "../../shared/pause.js";
import { makeFilter, filterFor, norm, normSaid, NOISE } from "../../shared/filters.js";
import { keepInArea, keepSteps, inArea, crosses, boxParts, plainBox } from "../../shared/area.js";
import { buildingOutlines } from "./buildingrels.js";
import { WALK_RULES } from "./routing.js";
import { boundaryOf, parentsOf } from "../../shared/boundaries.js";
import { CUT } from "../../shared/cut.js";
import { latestUrl } from "../../shared/latest.js";
import { LIVE_GOBLIN, LIVE_NAMES } from "../../shared/live.js";
import { gone } from "../../pages/gone.js";
import { mainBox } from "./mainbox.js";
import { countryOf } from "./brands.js";

// A place's parents' ids, nearest first; [] if it has no boundary.
const parentIds = async (osm, opts) => ((await parentsOf(osm, opts)) ?? []).map((p) => p.osm);

export { layerFilter } from "../../shared/filters.js";

let gobPromise = null;
let reopen = false; // a newer nightly build went live: open it

// Open the archive once and keep it until a newer nightly build replaces it.
// Stored data from older builds is deleted then. The result: { info,
// tileCount(bbox), query({ bbox, filter: [name, ...args], area, onProgress,
// signal, maxExtraTiles }) }; with `area` (js/shared/area.js), only the features
// in it come back.
export function getGob() {
  gobPromise ||= (GOBLIN ? openWithGoblin() : typeof Worker === "undefined" ? openHere() : openWorker()).then(acrossing).catch((err) => {
    gobPromise = null;
    throw err;
  });
  return gobPromise;
}

// The map data, for a box across 180° too (js/shared/area.js crosses, #1315): a query reads its
// two halves' tiles (the globe's width, kept to them); its size, as the globe's width's, as it was.
function acrossing(g) {
  const q = (fn) => fn && ((o, ...rest) => fn(o?.bbox && crosses(o.bbox) ? { ...o, bbox: plainBox(o.bbox), boxes: o.boxes || boxParts(o.bbox) } : o, ...rest));
  const b = (fn) => fn && ((bbox, ...rest) => fn(plainBox(bbox), ...rest));
  return { ...g, query: q(g.query), warm: q(g.warm), tileCount: b(g.tileCount), tileBytes: b(g.tileBytes), queryBytes: b(g.queryBytes), queryPlan: b(g.queryPlan), size: b(g.size), prefetch: b(g.prefetch) };
}

/**
 * Starts what every map needs before its first layer, and that doesn't depend on
 * the place: the map data's header (getGob) and the boundary file's pointer. A
 * query needs both only after the place is found, so started here (js/main.js,
 * when a map is about to be drawn) they're read while the place is looked up.
 */
export function warmUp() {
  getGob().catch(() => {}); // the query will say what went wrong
  boundaryOf("").catch(() => {}); // "": no place, so the pointer alone
}

/**
 * Runs a query (`q` as for getGob().query). When a newer nightly build went
 * live meanwhile (the archive changed under us), opens the new one and runs
 * it again, once. Every query goes through here.
 */
async function query(q) {
  return count(await queryOnce(q));
}

async function queryOnce(q) {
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

// The map data the queries read, added up for js/main.js to show: each tile once,
// downloaded or from a cache (memory, or the browser's store).
// (A read is [tile, bytes, downloaded?, requests (1 if not given)]: a reader may
// download several pieces in one request.)
let reads = new Map(); // tile -> { bytes, downloaded, requests }
// And all the session's downloads (issue #274): a piece downloaded again later
// (gone from the caches) counts again.
const session = { bytes: 0, requests: 0 };
const sessionListeners = new Set();
export function count(fc) {
  const before = session.bytes;
  for (const [key, bytes, downloaded, requests = 1] of fc?.stats?.reads || []) {
    const r = reads.get(key);
    if (downloaded && !r?.downloaded) { session.bytes += bytes; session.requests += requests; }
    if (!r) reads.set(key, { bytes, downloaded: !!downloaded, requests: downloaded ? requests : 0 });
    else if (downloaded && !r.downloaded) Object.assign(r, { downloaded: true, requests });
  }
  if (session.bytes !== before) for (const f of sessionListeners) f({ ...session });
  return fc;
}
// The page's own downloads from files.furfle.com, as the browser times them (it
// sends Timing-Allow-Origin): the place index, outlines from the boundary file,
// timetables. (Queries read in workers, counted above; they aren't in the page's.)
// A cache hit transfers nothing.
if (typeof document !== "undefined" && typeof PerformanceObserver !== "undefined") {
  new PerformanceObserver((list) => {
    let more = 0;
    for (const e of list.getEntries()) if (e.name.startsWith("https://files.furfle.com/") && e.transferSize > 0) { session.bytes += e.encodedBodySize || e.transferSize; session.requests++; more++; }
    if (more) for (const f of sessionListeners) f({ ...session });
  }).observe({ type: "resource", buffered: true });
}

/** The map data downloaded this session: { bytes, requests }; `onChange` that, as it grows. */
export function sessionDownloads(onChange) {
  if (onChange) sessionListeners.add(onChange);
  return { ...session };
}
// How long the sidecar's queries were under way, since the last takeReadTime (ms):
// while any one is, overlapping ones once (for the "until the map settled" line).
let readMs = 0, readers = 0, readSince = 0;
function reading(p) {
  if (readers++ === 0) readSince = performance.now();
  const done = () => { if (--readers === 0) readMs += performance.now() - readSince; };
  p.then(done, done);
  return p;
}
export function takeReadTime() {
  const ms = readMs + (readers ? performance.now() - readSince : 0);
  readMs = 0;
  if (readers) readSince = performance.now();
  return ms;
}

/** The map data read since the last call: { bytes, downloaded, requests }, each tile once. */
export function takeTraffic() {
  const t = { bytes: 0, downloaded: 0, requests: 0 };
  for (const r of reads.values()) {
    t.bytes += r.bytes;
    if (r.downloaded) { t.downloaded += r.bytes; t.requests += r.requests; }
  }
  reads = new Map();
  return t;
}

// The goblin sidecar (js/goblin), the planet's: queries inside its extent read
// from it, the rest from the GOB. ?data=gob reads everything from the GOB.
// ?goblin=<name> picks another sidecar (files.furfle.com/site/goblin/<name>); on a local
// server, ?goblinurl=<url> too (a build served by tools/serve.mjs --goblins:
// /goblins/<name>), or ?cut=<url> (js/shared/cut.js). (Where there's no page, in tests, the GOB.)
const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const local = typeof location !== "undefined" && ["localhost", "127.0.0.1"].includes(location.hostname);
const GOBLIN = typeof location !== "undefined" && params.get("data") !== "gob";
// (As a whole URL: the worker's own is another, js/goblin/worker.js.)
const GOBLIN_URL = CUT || (local && params.get("goblinurl") && !params.has("goblin")
  ? new URL(params.get("goblinurl"), location.href).href.replace(/\/+$/, "")
  : `https://files.furfle.com/site/goblin/${/^[a-z0-9-]+$/.test(params.get("goblin") || "") ? params.get("goblin") : LIVE_GOBLIN}`);
export const usingGoblin = () => GOBLIN;
// ?latest: with the edits since (js/shared/latest.js), over the build they're of, not ?goblin's.
// (Name search and suggestions are still the full build's.)
const LATEST = CUT ? null : latestUrl();
/** Up to when those edits are, once they're read; else null. */
export let latestTo = null;
// A name index (goblin-rs names, #334) for pins by name and address: the planet's,
// or ?names=<name> (files.furfle.com/site/goblin/<name>), or none with ?names=none; on a
// local server, ?namesurl=<url> too. (Where there's no page, in tests, none.)
const NAMES = params.get("names") === "none" ? null : /^[a-z0-9-]+$/.test(params.get("names") || "") ? params.get("names") : typeof location !== "undefined" ? LIVE_NAMES : null;
// (A region's cut, js/shared/cut.js: its own, tools/furfle.)
export const NAMES_URL = CUT && !params.has("names") && !params.has("namesurl") ? `${CUT}/names` : local && params.get("namesurl") && !params.has("names") ? params.get("namesurl") : NAMES && `https://files.furfle.com/site/goblin/${NAMES}`;

async function openWithGoblin() {
  // In a worker (js/goblin/worker.js), as the GOB is; on the page where there are none (tests).
  const goblin = typeof Worker === "undefined" ? await goblinHere() : await goblinWorker();
  // The GOB only once a query is outside the sidecar: opening it (its header and
  // catalog, from a 140 GB file) is seconds the sidecar's own queries needn't wait.
  let gobPromise = null;
  const gob = () => (gobPromise ||= (typeof Worker === "undefined" ? openHere() : openWorker()).catch((err) => { gobPromise = null; throw err; }));
  latestTo = goblin.info?.latest ?? null;
  const e = goblin.extent;
  // (A region's cut, tools/furfle: every query, cut to its region, not the GOB's:
  // it's what's been taken to use here.)
  const inside = goblin.info?.region ? () => true : (b) => b[0] >= e[0] && b[1] >= e[1] && b[2] <= e[2] && b[3] <= e[3];
  return {
    info: { goblin: goblin.info },
    tileCount: async (bbox) => (inside(bbox) ? goblin.tileCount(bbox) : (await gob()).tileCount(bbox)),
    tileBytes: async (bbox) => (inside(bbox) ? goblin.tileBytes(bbox) : (await gob()).tileBytes(bbox)),
    queryBytes: async (bbox, filter) => (inside(bbox) ? goblin.queryBytes(bbox, filter) : (await gob()).tileBytes(bbox)),
    queryPlan: async (bbox, filter, opts) => (inside(bbox) ? goblin.queryPlan(bbox, filter, opts) : { bytes: await (await gob()).tileBytes(bbox), themes: {} }),
    size: async (bbox, filters, over) => {
      if (inside(bbox)) return goblin.size(bbox, filters, over);
      const g = await gob(), [tiles, bytes] = await Promise.all([g.tileCount(bbox), g.tileBytes(bbox)]);
      const big = tiles > (over.tiles ?? Infinity) || bytes >= (over.bytes ?? Infinity);
      return { tiles, bytes, plans: big ? filters.map(() => ({ bytes, themes: {} })) : undefined };
    },
    query: async (q) => (inside(q.bbox) ? goblin.query(q) : (await gob()).query(q)),
    shapes: (refs) => goblin.shapes(refs),
    prefetch: (bbox) => inside(bbox) && goblin.prefetch(bbox),
    warm: async (q) => (inside(q.bbox) ? goblin.warm?.(q) : null),
  };
}

// ?goblincolumns=N: a box of N tiles or more reads the head columns (#333), for trying
// thresholds; 0 for every box, none for never.
// ?goblinkinds=N: the same for the by-kind copy (js/goblin/kinds.js).
// ?goblinchoose=none: a copy whenever a query can read it, not only where it's cheaper
// than the tiles (js/goblin/index.js query's choose).
function goblinColumns() {
  const at = (name) => { const v = params.get(name); return v === null ? undefined : v === "none" ? Infinity : Number(v); };
  const out = {};
  if (at("goblincolumns") !== undefined) out.columns = at("goblincolumns");
  if (at("goblinkinds") !== undefined) out.kinds = at("goblinkinds");
  if (params.get("goblinchoose") === "none") out.choose = false;
  return out;
}

async function goblinHere() {
  const g = await (LATEST ? openLatest : openGoblin)(LATEST || GOBLIN_URL, { bust: params.has("goblinbust"), ...goblinColumns() });
  const coarse = new Map(); // (as js/goblin/worker.js's)
  return {
    info: g.info,
    extent: g.extent,
    tileCount: async (bbox) => (await g.tilesFor(bbox)).length,
    tileBytes: async (bbox) => g.tileBytes(bbox),
    queryBytes: async (bbox, filter) => planned(g, bbox, filter),
    queryPlan: async (bbox, filter, opts) => plannedBy(g, bbox, filter, opts),
    size: async (bbox, filters, over) => sized(g, bbox, filters, over),
    query: async ({ filter, area, ...q }) => {
      const fc = await g.query({ ...q, filter: filterFor(filter), ...hintsOf(filter) });
      for (const f of fc.features) if (f.properties["@coarse"] !== undefined && !f.properties["@cut"]) coarse.set(`${f.properties["@type"]}/${f.properties["@id"]}`, f);
      return keepInArea(fc, area);
    },
    // (As js/goblin/worker.js's shapes.)
    shapes: async (refs) => {
      const fs = refs.map((r) => coarse.get(r)).filter(Boolean);
      return shapesAnswer(fs, coarse, (await g.shapesFor(fs)).stats);
    },
    prefetch: (bbox) => g.prefetch(bbox),
    warm: async (q) => ({ stats: { reads: (await g.query({ ...q, filter: filterFor(q.filter), ...hintsOf(q.filter) })).stats.reads } }),
  };
}

async function goblinWorker() {
  const w = new Worker(new URL("../../goblin/worker.js", import.meta.url), { type: "module", name: FROM });
  const waiting = new Map(); // id -> { resolve, reject, onProgress }
  let next = 0;
  w.onmessage = ({ data: m }) => {
    const p = waiting.get(m.id);
    if (!p) return;
    if (m.progress) return p.onProgress?.(m.progress);
    if (m.part) return void (p.parts ||= []).push(m.part);
    waiting.delete(m.id);
    if (!m.error) p.resolve(joinParts(p.parts, m.result));
    else { gone(m.error.message); p.reject(Object.assign(new Error(m.error.message), { name: m.error.name })); }
  };
  w.onerror = (e) => {
    for (const p of waiting.values()) p.reject(new Error(`goblin worker: ${e.message || "failed"}`));
    waiting.clear();
  };
  const call = (msg, { onProgress, signal } = {}) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const id = ++next;
    waiting.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, ...msg });
    signal?.addEventListener("abort", () => {
      if (!waiting.delete(id)) return;
      w.postMessage({ id, op: "cancel" });
      reject(signal.reason);
    }, { once: true });
  });
  const { info, extent } = await call({ op: "open", url: GOBLIN_URL, latest: LATEST, bust: params.has("goblinbust"), ...goblinColumns() });
  return {
    info,
    extent,
    tileCount: (bbox) => call({ op: "tileCount", bbox }),
    tileBytes: (bbox) => call({ op: "tileBytes", bbox }),
    queryBytes: (bbox, filter) => call({ op: "queryBytes", bbox, filter }),
    queryPlan: (bbox, filter, opts) => call({ op: "queryPlan", bbox, filter, opts }),
    size: (bbox, filters, over) => call({ op: "size", bbox, filters, over }),
    query: ({ onProgress, signal, ...q }) => reading(call({ op: "query", q }, { onProgress, signal })),
    shapes: (refs) => reading(call({ op: "shapes", refs })),
    prefetch: (bbox) => w.postMessage({ op: "prefetch", bbox }),
    warm: (q) => reading(call({ op: "warm", q })),
  };
}

async function openHere() {
  const store = cacheStore();
  const gob = await openGob(DEFAULT_GOB_URL, { store });
  store?.prune(gob.info.guid).catch(() => {});
  return { info: gob.info, tileCount: async (bbox) => gob.tilesFor(bbox).length, tileBytes: async (bbox) => gob.tilesFor(bbox).reduce((n, t) => n + t.bytes, 0), query: async ({ filter, area, ...q }) => keepInArea(await gob.query({ ...q, filter: makeFilter(filter) }), area) };
}

let worker = null;
let nextId = 0;
const pending = new Map(); // id -> { resolve, reject, onProgress }

async function openWorker() {
  if (!worker) {
    worker = new Worker(new URL("./gobworker.js", import.meta.url), { type: "module", name: FROM });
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
    tileBytes: (bbox) => call({ op: "tileBytes", bbox }),
    query: ({ onProgress, signal, ...q }) => call({ op: "query", q }, { onProgress, signal }),
  };
}

/**
 * The progress line under a layer being read: which tile or shape, and where
 * its data came from. Tiles already in this browser (the cache, kept until
 * the nightly build changes) aren't downloaded: say so, so reading them
 * doesn't look like downloading.
 * @param {{phase: "tiles"|"relations", done: number, total: number, bytes: number, downloaded: number}} p  (js/gob query onProgress)
 */
export function progressDetail(p) {
  const step = `${p.phase === "tiles" ? "tile" : "assembling shape"} ${p.done} of ${p.total}`;
  const mb = (b) => `${Math.max(0.1, b / 1e6).toFixed(1)} MB`;
  const cached = Math.max(0, p.bytes - p.downloaded);
  if (p.downloaded > 0) return `${step} · ${mb(p.downloaded)} downloaded${cached > 0 ? `, ${mb(cached)} from cache` : ""}`;
  return cached > 0 ? `${step} · from cache` : step;
}

/**
 * Several queries' progress (layers read at once) as one, for progressDetail:
 * their tiles, summed, while any has tiles still to read; then the shapes
 * they're assembling. `tiles[i]`, `shapes[i]`: query i's latest of each (or none).
 */
export function combinedProgress(tiles, shapes) {
  const sum = (ps, k) => ps.reduce((a, p) => a + (p?.[k] || 0), 0);
  const reading = tiles.some((p) => p && p.done < p.total) || !shapes.some(Boolean);
  const ps = reading ? tiles : shapes;
  const latest = tiles.map((p, i) => shapes[i] || p);
  return { phase: reading ? "tiles" : "relations", done: sum(ps, "done"), total: sum(ps, "total"), bytes: sum(latest, "bytes"), downloaded: sum(latest, "downloaded") };
}

/**
 * The progress line for layers read at once: their tiles (combinedProgress)
 * while any still has some to read, or hasn't begun; then what those not done
 * are doing (`steps[i]`: "finding outlines"; null once done).
 */
export function layersDetail(tiles, shapes, steps) {
  const reading = tiles.some((p, i) => steps[i] !== null && (!p || p.done < p.total));
  const doing = [...new Set(steps.filter((s) => s && s !== true))];
  if (!reading && doing.length) return doing.join(" · ");
  return tiles.some(Boolean) || shapes.some(Boolean) ? progressDetail(combinedProgress(tiles, shapes)) : undefined;
}

// Human-readable description of what a layer asks for.
export function describeQuery(layer, bbox) {
  const area = bbox ? `\nbbox ${bbox.map((x) => x.toFixed(4)).join(", ")}` : "";
  if (layer.source) return `${describeSource(layer.source)}${area}`;
  const tags = Object.entries(layer.tags)
    .map(([k, v]) => (v === "*" ? k : `${k}=${Array.isArray(v) ? v.join("|") : v}`))
    .join(" ");
  const not = (layer.not || []).map((p) => Object.entries(p).map(([k, v]) => (v === null ? `no ${k}` : `${k}=${[].concat(v).join("|")}`)).join(" ")).join("; ");
  const types = layer.types === "rel" ? "relations" : "nodes, ways, relations";
  // A long list (groceries' 150 convenience-store brands): its first few and how many.
  const values = (v) => { const a = [].concat(v); return a.length > 6 ? `${a.slice(0, 3).join("|")}|… (${a.length} values)` : a.join("|"); };
  const also = (layer.also || []).map((p) => Object.entries(p).map(([k, v]) => (v === "*" ? k : `${k}=${values(v)}`)).join(" ")).join("; ");
  return `${types} with ${tags}${also ? `, or ${also}` : ""}${not ? `, not ${not}` : ""}${area}`;
}

// Bigger areas mean hundreds of MB of map data: refuse them with a clear message.
export const MAX_TILES = 150;
// On the goblin sidecar a tile is cheap where there's little in it: a box of more
// tiles is still fine if all its sidecars come to at most this (Utah, 173 tiles, is
// 43 MB; Paris, 15 tiles, 38). A query reads less: only the sidecars that can match.
export const MAX_GOBLIN_BYTES = 100e6;

// A query that reads less than this (its plan, js/goblin/plan.js) is light: the limits
// on a box's size don't hold it back (hospitals in Ontario, with the by-kind copy). Only
// light: what a query reads isn't how many features it finds (Ontario's buildings are
// 28 MB, and millions of them), and the box's size still stands for that. (Ski areas
// in BC read 10.6 MB: their land chunks whole, #383.)
export const LIGHT_BYTES = 20e6;

/** Whether a box of `tiles` tiles is too large; `bytes`, its sidecars' (the goblin sidecar's only). */
export const tooLarge = (tiles, bytes) => tiles > MAX_TILES && (bytes === undefined || bytes > MAX_GOBLIN_BYTES);

// Each box's size, per opened archive: every layer's query asks first, and a
// message adds a layer or two to the same area (issue #286: one round trip to
// the worker fewer before each query).
const sizes = new WeakMap(); // archive -> Map(bbox (and layer) -> Promise of { tooBig, tiles, bytes, reads })

/** A layer's query, as js/shared/filters.js makeFilter takes it. */
const layerQuery = (layer) => ["layer", layer, virtualKeys(layer)];

// What the worker said of a box, per opened archive: its tiles, their bytes, a layer's
// plan, asked once however many checks ask (a big place's: bytesFor, isLight, then
// sizeOf, one after another: BC's ski runs, six round trips, 0.8 s).
const answers = new WeakMap(); // archive -> Map(what and box -> Promise)
function asked(g, key, ask) {
  if (!answers.has(g)) answers.set(g, new Map());
  const known = answers.get(g);
  if (!known.has(key)) {
    const p = ask();
    p.catch(() => known.delete(key));
    known.set(key, p);
  }
  return known.get(key);
}
const tileCountOf = (g, bbox) => asked(g, `n ${bbox.join()}`, () => g.tileCount(bbox));
const tileBytesOf = (g, bbox) => asked(g, `b ${bbox.join()}`, () => g.tileBytes(bbox));
// ({ bytes, themes }: themes only where the archive says them.)
const planKey = (bbox, layer) => `p ${bbox.join()} ${JSON.stringify(layerQuery(layer))}`;
const planOf = (g, bbox, layer) => asked(g, planKey(bbox, layer), async () =>
  (g.queryPlan ? g.queryPlan(bbox, layerQuery(layer)) : { bytes: await g.queryBytes(bbox, layerQuery(layer)), themes: {} }));

// All of those for a box in one round trip, where the archive can (the sidecar's
// worker: g.size), its layers' plans where it's big (js/goblin/plan.js sized). Each
// reply from the worker waits while the page is busy (drawing the map, a place's
// outline), so three trips one after another waited three times.
async function primed(g, bbox, layers, over) {
  if (!g.size) return;
  const b = bbox.join();
  if (!answers.has(g)) answers.set(g, new Map());
  const known = answers.get(g);
  const qs = g.queryPlan || g.queryBytes ? layers.filter((l) => l && !l.source && !known.has(planKey(bbox, l))) : [];
  if (known.has(`n ${b}`) && known.has(`b ${b}`) && !qs.length) return;
  const p = g.size(bbox, qs.map(layerQuery), over);
  for (const [k, v] of [[`n ${b}`, (r) => r.tiles], [`b ${b}`, (r) => r.bytes]]) if (!known.has(k)) asked(g, k, () => p.then(v));
  const { plans } = await p;
  plans?.forEach((plan, i) => asked(g, planKey(bbox, qs[i]), async () => plan));
}

/** Asks for a box's size, and its layers' plans if it's `bigBytes` or more, in one
 *  round trip: bytesFor and isLight then have them. */
export async function primeSize(bbox, layers, bigBytes) {
  await primed(await getGob(), bbox, layers, { bytes: bigBytes });
}

/** Reads a layer's data ahead: its query by the box, in the sidecar's worker, only its
 *  reads sent back (counted, as a query's). A fetchLayer of it soon after (js/main.js: a
 *  map opened again, while the basemap loads) then finds what it reads and keeps in the
 *  cache. Not a box too large. */
// (A layer's huge areas and lines: their coarse outlines, drawn as they are until the map
// is zoomed in, fullShapes (#905). Not where a plugin may look inside them: only those that
// need of its own things their tags (transit, poi, numbers, #949), no more than a point
// (within: an unnamed thing's; open: its time zone's; chain: how far apart two are) or a
// size (size: measure's, an outline's its "@size", a line's its "@length", #948).)
const COARSE_OK = new Set(["within", "size", "tags", "open", "transit", "poi", "numbers", "chain"]);
export const coarseFor = (layer) => !layer.source && !virtualKeys(layer).length && !placesLike(layer)?.shapes && pluginsFor(layer).every((p) => COARSE_OK.has(p.id));

// A layer too big to load whole, of areas (France's lakes: 90% of them ponds, #1242): only
// those of the build's `split` or more (js/goblin/index.js minArea), if that's light. The
// others as the map is zoomed in: js/main.js smallView. (Areas by their kind: a layer of playgrounds,
// points and small areas alike, isn't one of its biggest.)
const AREA_KEYS = ["natural", "landuse", "water", "wetland"];
const ofAreas = (layer) => [layer.tags || {}, ...(layer.also || [])].every((t) => AREA_KEYS.some((k) => k in t));
async function leastFor(g, bbox, layer) {
  const split = g.info?.goblin?.split;
  if (!split || !g.queryPlan || !coarseFor(layer) || !ofAreas(layer)) return 0;
  const opts = { coarseShapes: true, minArea: split };
  return (await asked(g, `${planKey(bbox, layer)} ${split}`, () => g.queryPlan(bbox, layerQuery(layer), opts))).bytes < LIGHT_BYTES ? split : 0;
}

// What a view's small areas may read.
const SMALL_BYTES = 5e6;
/** Whether a box is small enough to read all of a layer's areas in, small ones too. */
export async function smallFit(bbox, layer) {
  const g = await getGob();
  return !!g.queryPlan && (await planOf(g, bbox, layer)).bytes < SMALL_BYTES;
}

export async function warmLayer(layer, bbox) {
  if (layer.source) return;
  try {
    const { tooBig, least } = await sizeOf(bbox, layer);
    if (tooBig) return;
    count(await (await getGob()).warm?.({ bbox, filter: layerQuery(layer), ...(coarseFor(layer) && { coarseShapes: true }), ...(least && { minArea: least }) }));
  } catch {}
}

/** Whether a box is too large to load: { tooBig, tiles, bytes, reads }; bytes only on the
 *  goblin sidecar, every theme of the box's tiles; with a layer, not too large if its query
 *  is light (LIGHT_BYTES): reads, what its plan reads (where asked). least: not too large
 *  only without its areas smaller than that, in square metres (not said: all of it, #1242). */
export async function sizeOf(bbox, layer = null) {
  const g = await getGob();
  if (!sizes.has(g)) sizes.set(g, new Map());
  const known = sizes.get(g);
  const key = layer ? `${bbox.join()} ${JSON.stringify(layerQuery(layer))}` : bbox.join();
  if (!known.has(key)) {
    const p = (async () => {
      if (GOBLIN) await primed(g, bbox, [layer], { tiles: MAX_TILES });
      const tiles = await tileCountOf(g, bbox);
      // (Its bytes and the layer's plan side by side: two round trips at once.)
      const big = tiles > MAX_TILES && GOBLIN;
      const [bytes, plan] = await Promise.all([big ? tileBytesOf(g, bbox) : undefined, big && layer && !layer.source && (g.queryPlan || g.queryBytes) ? planOf(g, bbox, layer) : undefined]);
      const tooBig = !(plan?.bytes < LIGHT_BYTES) && tooLarge(tiles, bytes);
      const least = tooBig && plan ? await leastFor(g, bbox, layer) : 0;
      return { tooBig: tooBig && !least, ...(least && { least }), tiles, bytes, reads: plan?.bytes, themes: plan?.themes };
    })();
    p.catch(() => known.delete(key));
    known.set(key, p);
  }
  return known.get(key);
}

// What a theme's chunk holds, for saying why a query reads so much.
const THEME_WORDS = { poi: "points of interest", buildings: "buildings", addresses: "addresses", points: "small points", land: "land data (forests, fields, lakes)", roads: "roads and paths", routes: "routes" };

/** "finding them here would read 34 MB of map data, and the limit is 20 MB. Most of it…" */
export function readsWhy(reads, themes = {}) {
  const mb = (n) => `${Math.max(1, Math.round(n / 1e6))} MB`;
  let s = `finding them here would read ${mb(reads)} of map data, and the limit is ${mb(LIGHT_BYTES)}.`;
  // (The biggest themes, one or two, that make up most of it.)
  const top = [];
  for (const [theme, n] of Object.entries(themes || {}).sort((x, y) => y[1] - x[1]).slice(0, 2)) {
    top.push([theme, n]);
    if (top.reduce((t, [, m]) => t + m, 0) > reads / 2) {
      const list = top.map(([t, m]) => `${mb(m)} of ${THEME_WORDS[t] || t}`).join(" and ");
      // (poi is in pieces by kind, so not read whole.)
      s += ` Most of it is ${list}, ${top.some(([t]) => t === "poi") ? "from" : "read whole from"} each map tile that has one of them.`;
      break;
    }
  }
  return s;
}

async function checkSize(bbox, what, layer = null) {
  const { tooBig, tiles, bytes, reads, themes, least } = await sizeOf(bbox, layer);
  // (What its query would read, where that's known: the limit that would have let it
  // through, and why it's so much, where one theme's chunks are most of it.)
  if (tooBig && reads !== undefined) throw new Error(`${what} is too large to load: ${readsWhy(reads, themes)} Zoom in, or pick a smaller place.`);
  if (tooBig) {
    const limit = bytes === undefined ? `the limit is ${MAX_TILES}` : `${Math.round(bytes / 1e6)} MB, the limit is ${MAX_GOBLIN_BYTES / 1e6} MB`;
    throw new Error(`${what} is too large to load (${tiles} map tiles, ${limit}). Zoom in, or pick a smaller place.`);
  }
  return least;
}

/**
 * The outline of a place from the place index: its OSM boundary relation's
 * (Multi)Polygon, or a park's or ski area's way, or null when it has none
 * ("n…" places). From the boundary file (js/shared/boundaries.js: any size,
 * simplified to about 10 m); else assembled from the tiles, unless it's too
 * large or can't be. Callers fall back to the place's box. `fetch`: for the
 * boundary file (tests).
 */
export async function fetchOutline(place, { onProgress, signal, fetch: fetchFn = globalThis.fetch } = {}) {
  // The map's data, read ahead while the outline is: a layer in the place comes next.
  // (Its main land's: js/map/core/mainbox.js.)
  if (place.bbox) getGob().then((g) => g.prefetch?.(mainBox(place)), () => {});
  // A boundary relation, or a way drawn round a park or a ski area.
  const m = /^([rw])(\d+)$/.exec(place.osm || "");
  // A point: only a continent's (data-places makes theirs from their countries: North America's
  // n36966063), in the boundary file, never the tiles (#1315).
  if (!m) {
    if (!/^n\d+$/.test(place.osm || "")) return null;
    try {
      const g = (await boundaryOf(place.osm, { fetch: fetchFn }))?.geometry;
      return g && (g.type === "Polygon" || g.type === "MultiPolygon") ? g : null;
    } catch (err) {
      console.warn(`boundary file: ${err.message}`);
      return null;
    }
  }
  try {
    const g = (await boundaryOf(place.osm, { fetch: fetchFn }))?.geometry;
    if (g && (g.type === "Polygon" || g.type === "MultiPolygon")) return g;
  } catch (err) {
    console.warn(`boundary file: ${err.message}; reading ${place.osm} from the tiles`);
  }
  signal?.throwIfAborted?.();
  const id = Number(m[2]);
  if ((await (await getGob()).tileCount(place.bbox)) > MAX_TILES) return null;
  const fc = await query({ bbox: place.bbox, filter: [m[1] === "r" ? "relation" : "way", id], onProgress, signal });
  const g = fc.features[0]?.geometry;
  return g && (g.type === "Polygon" || g.type === "MultiPolygon") ? g : null;
}

/**
 * @returns {Promise<{ geojson: GeoJSON.FeatureCollection, stats: object }>}
 */
// Keys that say what kind of thing a feature is, for grouping name matches.
const KIND_KEYS = ["type", "route", "public_transport", "highway", "railway", "waterway", "leisure", "amenity", "shop", "tourism", "landuse", "natural", "boundary", "historic", "man_made", "aeroway", "building"];

const NAME_KEY = /^(?:name|brand|alt_name|official_name|short_name|old_name)(?::|$)/;
const wordCount = (normed) => normed.trim().split(" ").filter(Boolean).length;

/**
 * Whether `name` is most of what a feature is called (a name or its brand): at
 * least half its words. For things that may be a name ("ski areas", "burger
 * king"): "Burger King" and "The Home Depot" are, a sign called "Search Ski
 * Areas, Lifts, and Runs Stuie's Slope" isn't "ski areas".
 */
export function mostlyNamed(name, props) {
  const want = norm(name);
  return Object.entries(props).some(([k, v]) => NAME_KEY.test(k) && !NOISE.test(k) && typeof v === "string" && normSaid(v).includes(want) && wordCount(want) * 2 >= wordCount(norm(v)));
}

/**
 * Of the features `name` is most of the name of, those that may be what's meant. With
 * `kind`, the words are a kind of thing too, which is what's meant ("bus routes": not the
 * three collections called "TTC … Bus Routes"; "golf course": not only those with it in
 * their names, #1023), unless a chain is called just that ("beer store": The Beer Store):
 * CHAIN or more, and nothing else of nearly that name.
 */
const CHAIN = 5;
export function likelyNamed(name, features, { kind = false } = {}) {
  const fs = features.filter((f) => mostlyNamed(name, f.properties));
  if (!kind) return fs;
  const bare = (s) => norm(s).trim().replace(/^the /, "");
  return fs.length >= CHAIN && fs.every((f) => bare(f.properties.name || "") === bare(name)) ? fs : [];
}

/**
 * Features in the box whose name contains `name` as whole words ("ixpress",
 * "victoria park"), as tags for a layer showing them: the commonest kind of
 * matching feature (e.g. type=route route=bus) and their exact names. Null if
 * none match. With `area`, only matches in it. With `mostly`, only features
 * `name` is most of the name of (likelyNamed, with `kind`). With `like` (tag sets, as the
 * catalog's), matches of those kinds first.
 */
export async function findNamed(name, bbox, { area = null, signal, mostly = false, kind = false, like = null } = {}) {
  await checkSize(bbox, "This area");
  let { features: hits } = await query({ bbox, filter: ["name", name], area, signal });
  if (mostly) hits = likelyNamed(name, hits, { kind });
  if (!hits.length) return null;
  return namedLayer(name, hits, { like });
}

/**
 * Features named `name` from the name index (`search`: its named(), for the area), as
 * findNamed's answer: { found, layer, scanTiles }. found: how many it has (for a maybe,
 * likelyNamed's, with `kind`); layer: namedLayer's, if any; scanTiles:
 * whether to look in the area's tiles instead. Yes if the index failed, or has none of a
 * name that surely is one ("show the ixpress": an index built before routes were, #406);
 * not for a maybe ("bus routes"), which the tiles nearly never have either: reading every
 * theme of Kitchener's tiles to find none was ~7 MB of "bus routes in kitchener"'s 13 MB.
 */
export async function fromNameIndex(name, search, { maybe = false, kind = false, like = null, onError = () => {} } = {}) {
  let fs;
  try {
    fs = await search();
  } catch (err) {
    onError(err);
    return { found: 0, layer: null, scanTiles: true };
  }
  if (maybe) fs = likelyNamed(name, fs, { kind });
  if (fs.length) return { found: fs.length, layer: namedLayer(name, fs, { like }), scanTiles: false };
  return { found: 0, layer: null, scanTiles: !maybe };
}

/**
 * findNamed's answer from the features named `name`: the tags for a layer of
 * the commonest kind among them (of the kinds `like`, if any), and every match.
 */
export function namedLayer(name, hits, { like = null } = {}) {
  const want = norm(name);
  const says = (v) => typeof v === "string" && normSaid(v).includes(want);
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
  // The kind the name says first ("victoria park": the park, not its station), else the commonest.
  const said = (p) => (like || []).some((t) => Object.entries(t).every(([k, v]) => (v === "*" ? p[k] !== undefined : Array.isArray(v) ? v.includes(p[k]) : p[k] === v)));
  const [key, group] = [...groups].sort((a, b) => said(b[1][0].properties) - said(a[1][0].properties) || b[1].length - a[1].length)[0];
  const relations = group.every((f) => f.properties["@type"] === "relation");
  const types = relations ? "rel" : "nwr";
  // A brand they all share: by brand, so every one of its places shows.
  const brands = new Set(group.map((f) => f.properties.brand));
  const [brand] = brands;
  // `features`: every match, of any kind (to pin one: js/map/core/pins.js namedPins).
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
export async function namedFeatures(bbox, { area = null, signal, onProgress } = {}) {
  await checkSize(bbox, "This area");
  return (await query({ bbox, filter: ["named"], area, signal, onProgress, maxExtraTiles: 0 })).features;
}

/** Features in the box with house number `number` ("35", "12b"), to find an address (js/map/core/pins.js). */
export async function findAddress(number, bbox, { area = null, signal, onProgress } = {}) {
  await checkSize(bbox, "This area");
  return (await query({ bbox, filter: ["address", number], area, signal, onProgress })).features;
}

/**
 * The countries of the map ([code, …], js/map/core/brands.js): each place's,
 * from its parents in the boundary file, or for a place it hasn't got (a
 * town known only as a point), the one at its middle; with no places, the
 * one at the middle of the map's box. Those it can't tell are left out.
 */
export async function mapCountries(places, countries, { bbox = null, fetch: fetchFn = globalThis.fetch, base, at = countryAt, signal } = {}) {
  if (!countries) return [];
  const opts = { fetch: fetchFn, ...(base ? { base } : {}) };
  const middle = ([w, s, e, n]) => [(w + e) / 2, (s + n) / 2];
  try {
    const codes = places?.length
      ? await Promise.all(places.map(async (p) => countryOf(p.osm, await parentIds(p.osm, opts), countries) || (p.bbox && at(middle(p.bbox), countries, { ...opts, signal }))))
      : bbox ? [await at(middle(bbox), countries, { ...opts, signal })] : [];
    return [...new Set(codes.filter(Boolean))];
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn(`boundary file: ${err.message}; no brands by country`);
    return [];
  }
}

/**
 * The country at a point: that of the smallest boundary around it in the
 * point's tiles (admin level 7 and up: municipalities, districts), whose
 * outline the boundary file has. Null if there's none (the sea).
 */
export async function countryAt([x, y], countries, { signal, ...opts } = {}) {
  const r = 1e-4;
  const { features } = await query({ bbox: [x - r, y - r, x + r, y + r], filter: ["hereAreas"], relations: "tags", maxExtraTiles: 0, signal });
  const admin = features.filter((f) => f.properties.boundary === "administrative").sort((a, b) => +b.properties.admin_level - +a.properties.admin_level);
  for (const f of admin) {
    const osm = `r${f.properties["@id"]}`;
    const g = (await boundaryOf(osm, { ...opts, maxBytes: OUTLINE_BYTES }))?.geometry;
    if (g && /^(Multi)?Polygon$/.test(g.type) && inArea([x, y], [g])) return countryOf(osm, await parentIds(osm, opts), countries);
  }
  return null;
}

/**
 * A layer's features in the box, with the facts its plugins add
 * (js/map/plugins/): { geojson, fields (as js/map/plugins/ resolves them), stats,
 * later: promises of more facts }. `heightAt` (point, zoom): for
 * plugins that use heights. `area`: the area's outline (js/shared/area.js), if known, for plugins that fit to it.
 * `cut`: a promise of it (or null): a layer is cut to what's in it before its plugins look
 * things up (peaks in Canada: 20,551 of the 57,978 in its box), and says so (inArea).
 * `onFirst(geojson)`: its features as read, to draw while
 * its plugins look things up (issue #286); not called when there's
 * nothing to wait for, or when what's drawn would change (a filter on a
 * plugin's fact, ski areas drawn from their runs). Copies: the features
 * returned are others.
 */
export async function fetchLayer(layer, bbox, { onProgress, signal, heightAt, area = null, cut = null, onFirst } = {}) {
  // One box, or several (js/map/core/near.js boxesAround): the goblin sidecar reads
  // only theirs; the GOB, the box round them all.
  // (brief: tags; points with only those tags are wanted, js/shared/brief.js. The GOB's
  // reader, and one not in a worker, give them whole.)
  const osm = async (b, rules, { brief = null } = {}) => {
    const boxes = Array.isArray(b[0]) ? b : null;
    if (boxes && !boxes.length) return [];
    const bbox = boxes ? [Math.min(...boxes.map((x) => x[0])), Math.min(...boxes.map((x) => x[1])), Math.max(...boxes.map((x) => x[2])), Math.max(...boxes.map((x) => x[3]))] : b;
    const fc = await query({ bbox, ...(boxes ? { boxes } : {}), ...(brief ? { brief } : {}), filter: ["rules", rules], signal, maxExtraTiles: 0 });
    return fc.brief ? fromBrief(fc.brief) : fc.features;
  };
  // Features with any of these house numbers, to place rows by address (js/map/plugins/sheet).
  const addresses = async (b, numbers) => (await query({ bbox: b, filter: ["address", numbers], signal, maxExtraTiles: 0 })).features;
  // After its tiles, what it's doing (outlines, a plugin's lookups), for the progress line.
  const onStep = (step) => onProgress?.({ phase: "step", step });
  // Places drawn otherwise as areas (a ski area that's a site=piste relation of its runs: js/map/plugins/skiareas.js).
  const shapes = !layer.source && placesLike(layer)?.shapes;
  const { stats, ...geojson } = await layerFeatures(layer, bbox, { onProgress, onStep, signal, heightAt, osm, addresses, area });
  if (shapes) { onStep("finding outlines"); geojson.features = await shapes(geojson.features, outlineOf); }
  let read = {}; // (how many there were before the cut)
  if (!layer.source) {
    const within = await cut;
    if (within) {
      read = { read: geojson.features.length };
      geojson.features = await inSlices(keepSteps(geojson.features, within), signal);
      geojson.inArea = true;
    }
    // Drawn now, if more is to come: the plugins' lookups.
    if (onFirst && looksUp(layer) && !shapes && !virtualKeys(layer).length) onFirst({ ...geojson, features: geojson.features.map((f) => ({ ...f, properties: { ...f.properties } })) });
  }
  const r = await enrichLayer(geojson.features, layer, { bbox, signal, osm, heightAt, onStep, outlineOf, least: geojson.least });
  geojson.features = r.features;
  return { geojson, fields: r.fields, later: r.later, stats: { ...stats, ...read, ...r.stats } };
}

/**
 * The whole shapes of features a layer has as coarse outlines ("@coarse", #905), by
 * "type/id": { ref: geometry }, of those the reader still has (none from the GOB).
 */
export async function fullShapes(refs) {
  const opened = await getGob();
  if (!refs.length || !opened.shapes) return {};
  // (Their reads counted, as a query's: the map data downloaded, #980.)
  return count(await opened.shapes(refs)).shapes;
}

/**
 * The paths and streets people can walk on in the box (js/map/core/routing.js
 * WALK_RULES), from the GOB. Walking distances now come from the basemap's
 * tiles (js/map/core/ofmways.js); this is what tools/walk-compare.mjs checks them against.
 */
export async function walkways(bbox, { signal } = {}) {
  return (await query({ bbox, filter: ["rules", WALK_RULES], signal })).features;
}

// The layer's own features: from its plugin (js/map/plugins/: features), or the GOB.
async function layerFeatures(layer, bbox, { onProgress, onStep, signal, heightAt, osm, addresses, area }) {
  if (!layer.source) {
    const least = await checkSize(bbox, "This area", layer);
    const fc = await query({ bbox, filter: layerQuery(layer), ...(coarseFor(layer) && { coarseShapes: true }), ...(least && { minArea: least }), onProgress, signal });
    if (least) fc.least = least;
    // Building relations as their outlines, not their members' lines (js/map/core/buildingrels.js).
    fc.features = buildingOutlines(fc.features);
    return fc;
  }
  const p = sourcePlugin(layer);
  if (!p) throw new Error(`no plugin "${layer.source.plugin}" supplies features`);
  const features = await p.features({ bbox: plainBox(bbox), layer, signal, osm, addresses, heightAt, area });
  signal?.throwIfAborted();
  return { type: "FeatureCollection", features: Array.isArray(features) ? features : [], stats: {} };
}

/**
 * The admin boundaries of `level` (kind "admin"), or a plugin's kind of
 * place (js/map/plugins/: "winter_sports", ski areas), at a point, with whole outlines, for places to offer
 * (js/map/core/expand.js). Big outlines need many tiles beyond the point's.
 */
export async function containersAt([x, y], kind, level, { signal } = {}) {
  const r = 1e-4;
  const places = kind === "admin" ? null : placesOfKind(kind);
  const fc = await query({ bbox: [x - r, y - r, x + r, y + r], filter: places ? ["rules", places.rules] : ["containers", level], maxExtraTiles: 64, signal });
  const features = places?.shapes ? await places.shapes(fc.features, outlineOf) : fc.features;
  return features.filter((f) => !f.properties["@incomplete"] && /Polygon/.test(f.geometry?.type || ""));
}

/**
 * The named mall a point is in, or null (issue #156): for pin suggestions
 * with no address, "in Fairview Park" says where they are better than the
 * streets near. Its outline may reach past the point's tiles.
 */
export async function mallAt([x, y], { signal } = {}) {
  const r = 1e-4;
  const fc = await query({ bbox: [x - r, y - r, x + r, y + r], filter: ["rules", [{ shop: "mall", name: "*" }]], maxExtraTiles: 16, signal });
  const malls = fc.features.filter((f) => /Polygon/.test(f.geometry?.type || "") && inArea([x, y], [f.geometry]));
  return malls.length ? mallPhrase(String(malls[0].properties.name).trim()) : null;
}

/** A place's admin level (its boundary relation's admin_level), or null. */
export async function adminLevelOf(place, { signal } = {}) {
  const m = /^r(\d+)$/.exec(place?.osm || "");
  if (!m) return null;
  const fc = await query({ bbox: place.bbox, filter: ["relation", Number(m[1])], signal });
  return fc.features[0]?.properties.admin_level ?? null;
}

/** How many map tiles a box needs, against MAX_TILES. */
export const tilesFor = async (bbox) => tileCountOf(await getGob(), bbox);

/** How many bytes of map data a box's tiles are (compressed), before reading any (issue #4). */
export const bytesFor = async (bbox) => tileBytesOf(await getGob(), bbox);

/** Whether reading a layer's features in a box is light (LIGHT_BYTES: its query's plan, on
 *  the goblin sidecar). A layer of its own source (a plugin's): yes. */
export async function isLight(bbox, layer) {
  if (layer.source) return true;
  const g = await getGob();
  return !!(g.queryPlan || g.queryBytes) && ((await planOf(g, bbox, layer)).bytes < LIGHT_BYTES || !!(await leastFor(g, bbox, layer)));
}

/** How many bytes reading these layers in a box takes (their queries' plans), or null where
 *  that isn't known: no layers, or one of its own source (a plugin's). */
export async function readsFor(bbox, layers) {
  const g = await getGob();
  if (!layers.length || layers.some((l) => l.source) || !(g.queryPlan || g.queryBytes)) return null;
  return (await Promise.all(layers.map((l) => planOf(g, bbox, l)))).reduce((n, p) => n + p.bytes, 0);
}

/**
 * Every feature that says what it is in a small box, for "what's here?",
 * but the boundaries (boundariesIn). Only the tiles under the box: shapes
 * that reach past them aren't chased (more tiles bought little but time).
 */
export async function thingsIn(bbox, { signal, quick = false } = {}) {
  // (quick: a first answer from the goblin sidecar, without what's slow to read: js/goblin.
  // On it, too, #779: not the by-kind copy, whose index (3.4 MB on the planet) choosing
  // would read to pick the tiles for a box this small; and only the routes something in
  // the box is part of, not every long route through its tiles, shapes and all.)
  return (await query({ bbox, filter: ["hereRest"], maxExtraTiles: 0, signal, copy: false, ...(quick ? { quick } : { linked: true }) })).features;
}

/**
 * The boundaries around a small box worth knowing (municipalities down to
 * neighbourhoods) and the national parks and protected areas it's in, for
 * "what's here?", with their OSM tags. Found in the box's tiles (read for
 * thingsIn already); outlines from the boundary file (js/shared/boundaries.js),
 * a few small reads each. Boundaries it hasn't got (or too big to fetch
 * quickly) are put together from the tiles, which is slow; parks it hasn't
 * got are left out. Regions, counties and the like are left out, being
 * costly and little help. If the file can't be read: all from the tiles.
 */
export async function boundariesIn(bbox, { signal, fetch: fetchFn = globalThis.fetch } = {}) {
  let found;
  try {
    // (Their tags alone: on the goblin sidecar, no huge shapes (France's regional parks'),
    // nor the by-kind copy's index, #779.)
    const { features } = await query({ bbox, filter: ["hereAreas"], relations: "tags", maxExtraTiles: 0, signal, shapes: false, copy: false });
    found = await Promise.all(features.map(async (f) => {
      const g = (await boundaryOf(`r${f.properties["@id"]}`, { fetch: fetchFn, maxBytes: OUTLINE_BYTES }))?.geometry;
      return { f, g: g && /^(Multi)?Polygon$/.test(g.type) ? g : null };
    }));
  } catch (err) {
    if (signal?.aborted) throw err;
    console.warn(`boundary file: ${err.message}; what's here reads boundaries from the tiles`);
    return boundariesFromTiles(bbox, ["hereBounds"], signal);
  }
  const out = found.filter(({ g }) => g).map(({ f, g }) => ({ ...f, geometry: g }));
  const rest = found.filter(({ f, g }) => !g && f.properties.boundary === "administrative").map(({ f }) => f.properties["@id"]);
  if (rest.length) out.push(...(await boundariesFromTiles(bbox, ["relations", rest], signal)));
  return out;
}

// Bigger outlines (~10 MB for a coastal county) are put together from the tiles instead.
const OUTLINE_BYTES = 512 * 1024;

// A place's outline from the boundary file, or null: none, too big, or the file can't be read.
async function outlineOf(osm) {
  try {
    const g = (await boundaryOf(osm, { maxBytes: OUTLINE_BYTES }))?.geometry;
    return g && /^(Multi)?Polygon$/.test(g.type) ? g : null;
  } catch (err) {
    console.warn(`boundary file: ${err.message}`);
    return null;
  }
}

async function boundariesFromTiles(bbox, filter, signal) {
  const fc = await query({ bbox, filter, maxExtraTiles: 32, signal });
  // A boundary that couldn't be closed may cover anywhere: leave it out.
  return fc.features.filter((f) => !f.properties["@incomplete"]);
}
