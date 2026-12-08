// How often transit routes run, from GTFS timetables (built ahead of time by
// tools/build-transit.mjs into small JSON files), matched to OSM route
// relations by route number and network.

// Where the built files are: data/transit/ when built locally (it isn't
// committed), else the transit-data branch, which a GitHub Action rebuilds.
export const TRANSIT_BASES = ["data/transit/", "https://raw.githubusercontent.com/cldellow/chat-map/transit-data/"];

// Frequency classes, by the wait between departures at weekday midday.
// widen: line width multiplier, so frequent routes stand out.
export const FREQ_CLASSES = [
  { id: "10", max: 10, label: "Every 10 min or better", color: "#1e3a8a", widen: 1.75 },
  { id: "15", max: 15, label: "Every 15 min or better", color: "#2563eb", widen: 1.4 },
  { id: "30", max: 30, label: "Every 30 min or better", color: "#38bdf8", widen: 1 },
  { id: "60", max: 60, label: "Every hour or better", color: "#94a3b8", widen: 1 },
  { id: "60+", max: Infinity, label: "Less than hourly", color: "#b8c2cf", widen: 0.8 },
  { id: "none", label: "No midday service", color: "#b8c2cf", widen: 0.8 },
  { id: "?", label: "Frequency unknown", color: "#a8a29e", widen: 0.8 },
];
const byId = new Map(FREQ_CLASSES.map((c, i) => [c.id, { ...c, rank: i }]));
/** A route feature's frequency colour. */
export const freqColor = (props) => (byId.get(props?._freq) || byId.get("?")).color;
/** A route feature's line width multiplier. */
export const freqWiden = (props) => (byId.get(props?._freq) || byId.get("?")).widen;
/** Draw order: the most frequent routes last, on top. */
export const freqRank = (props) => (byId.get(props?._freq) || byId.get("?")).rank;
/** The frequency classes a layer's routes fall in, most frequent first. */
export function freqClassesIn(fc) {
  const ids = new Set((fc?.features || []).filter((f) => !f.properties?._outside && f.properties?.type === "route").map((f) => f.properties._freq || "?"));
  return FREQ_CLASSES.filter((c) => ids.has(c.id));
}
export const freqClass = (wait) => (wait === null ? "none" : !Number.isFinite(wait) ? "?" : FREQ_CLASSES.find((c) => wait <= c.max).id);

const norm = (s) => String(s ?? "").trim().toLowerCase();

/**
 * The GTFS route an OSM route relation stands for, or null.
 * @param {object[]} feeds  built feed files (tools/build-transit.mjs)
 * @param {object} tags  the relation's OSM tags
 * @returns {{feed: object, id: string, route: object}|null}
 */
export function matchRoute(feeds, tags) {
  if (tags.type !== "route" || !feeds.length) return null;
  // The feeds this route's network (else operator) names; with neither, any.
  const says = norm(tags.network) || norm(tags.operator);
  const mine = says ? feeds.filter((f) => f.networks.some((n) => norm(n) === says)) : feeds;
  for (const feed of mine) {
    const gid = tags["gtfs:route_id"];
    if (gid && feed.routes[gid]) return { feed, id: gid, route: feed.routes[gid] };
  }
  const ref = norm(tags.ref);
  if (!ref) return null;
  const hits = [];
  for (const feed of mine) for (const [id, r] of Object.entries(feed.routes)) if (norm(r.ref) === ref) hits.push({ feed, id, route: r });
  return hits.length === 1 ? hits[0] : null;
}

/** Midday wait from a GTFS match: minutes, or null for no midday service. */
export const middayWait = (m) => m.route.waits.midday;

// ---- loading ----

let indexPromise = null;
const feedCache = new Map();

async function getJSON(url, fetchFn) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json(); // throws on an HTML fallback page
}

// The index of feeds, from the first base that has one.
function loadIndex(fetchFn) {
  indexPromise ||= (async () => {
    for (const base of TRANSIT_BASES) {
      try {
        return { base, index: await getJSON(base + "index.json", fetchFn) };
      } catch {}
    }
    return { base: null, index: { feeds: {} } };
  })();
  return indexPromise;
}

const overlaps = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/**
 * The feeds that cover any of `bbox` ([w, s, e, n]). Never throws: no data
 * means no feeds.
 */
export async function loadTransit(bbox, { fetch: fetchFn = globalThis.fetch } = {}) {
  const { base, index } = await loadIndex(fetchFn);
  const ids = Object.entries(index.feeds).filter(([, f]) => overlaps(f.bbox, bbox)).map(([id]) => id);
  const feeds = await Promise.all(ids.map((id) => {
    if (!feedCache.has(id)) feedCache.set(id, getJSON(`${base}${id}.json`, fetchFn).catch(() => (feedCache.delete(id), null)));
    return feedCache.get(id);
  }));
  return feeds.filter(Boolean);
}

/**
 * Adds what's known of each route's frequency to its properties, for the
 * popup and for shading: _wait (midday minutes; -1 for no midday service),
 * _freq (a FREQ_CLASSES id), and readable timetable fields.
 * `fallback(tags)` gives a wait from OSM tags for routes no feed has.
 */
export function annotateRoutes(features, feeds, fallback) {
  for (const f of features) {
    const p = f.properties;
    if (p.type !== "route") continue;
    const m = matchRoute(feeds, p);
    const wait = m ? middayWait(m) : fallback(p);
    p._freq = freqClass(m ? wait : Number.isFinite(wait) ? wait : NaN);
    p._wait = wait === null ? -1 : Number.isFinite(wait) ? wait : 999;
    if (m) {
      const w = m.route.waits;
      const fmt = (x) => (x === null ? "–" : `${x} min`);
      p["timetable: every"] = `peak ${fmt(w.peak)} · midday ${fmt(w.midday)} · evening ${fmt(w.evening)} · Sat ${fmt(w.saturday)} · Sun ${fmt(w.sunday)}`;
      if (m.route.span) p["timetable: weekdays"] = `${m.route.span[0]}–${m.route.span[1]}`;
      p["timetable: from"] = `${m.feed.name} GTFS, route ${m.id}`;
    }
  }
}
