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
  { id: "?", label: "No timetable data", color: "#a8a29e", widen: 0.8 },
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
// Names compared loosely: no accents, case or punctuation ("Société de transport
// de Montréal (STM)" → "societe de transport de montreal stm").
const loose = (s) => ` ${String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

// What a feed is called: the networks listed for it, its agencies, its own
// name, and their initials ("Société de transport de Laval" → "stl").
const SMALL = new Set(["de", "du", "des", "la", "le", "les", "l", "d", "of", "the", "and", "et"]);
const initials = (n) => n.trim().split(" ").filter((w) => !SMALL.has(w)).map((w) => w[0]).join("");
const namesOf = new WeakMap();
function feedNames(feed) {
  if (!namesOf.has(feed)) {
    const names = [...(feed.networks || []), ...(feed.agencies || []).map((a) => a.name), feed.name].map(loose).filter((n) => n.trim());
    const short = names.map(initials).filter((x) => x.length >= 2).map((x) => ` ${x} `);
    namesOf.set(feed, { names, short });
  }
  return namesOf.get(feed);
}
// Whether an OSM network or operator value means this feed: the same name, one
// inside the other as whole words ("TTC" in "Toronto Transit Commission (TTC)"),
// or the initials of one of its names ("STL").
function feedIs(feed, value) {
  const v = loose(value);
  if (!v.trim()) return false;
  const { names, short } = feedNames(feed);
  return names.some((n) => n === v || n.includes(v) || v.includes(n)) || short.includes(v);
}

// A route number as compared: no case, no leading zeros ("002" → "2").
const refKey = (s) => norm(s).replace(/(^|[^0-9])0+(?=\d)/g, "$1");
// Its base, without a branch or direction ("52B", "51-O", "31F" → "52", "51", "31").
const refBase = (s) => /^(\d+)\s*[-/ ]?\s*[a-z]{1,2}$/i.exec(refKey(s))?.[1] || null;

/**
 * The GTFS route an OSM route relation stands for, or null.
 * @param {object[]} feeds  built feed files (tools/build-transit.mjs)
 * @param {object} tags  the relation's OSM tags
 * @returns {{feed: object, id: string, route: object}|null}
 */
export function matchRoute(feeds, tags) {
  if (tags.type !== "route" || !feeds.length) return null;
  // The feeds its network names, else its operator; with neither, any.
  const by = (v) => (norm(v) ? feeds.filter((f) => feedIs(f, v)) : []);
  const byNetwork = by(tags.network);
  const mine = byNetwork.length ? byNetwork : norm(tags.network) || norm(tags.operator) ? by(tags.operator) : feeds;
  for (const feed of mine) {
    const gid = tags["gtfs:route_id"];
    if (gid && feed.routes[gid]) return { feed, id: gid, route: feed.routes[gid] };
  }
  const ref = refKey(tags.ref);
  if (!ref) return null;
  // By number, else by name ("Expo Line"; "Brown" for the "Brown Line"),
  // else by the number without its branch.
  const base = refBase(tags.ref);
  const named = (r) => { const n = norm(r.name); return n === ref || (!/\d/.test(ref) && [`${ref} line`, `${ref} branch`].some((x) => n === x || n.endsWith(` ${x}`))); };
  const tries = [(r) => refKey(r.ref) === ref, named, base && ((r) => refKey(r.ref) === base)].filter(Boolean);
  for (const ok of tries) {
    const hits = [];
    for (const feed of mine) for (const [id, r] of Object.entries(feed.routes)) if (ok(r)) hits.push({ feed, id, route: r });
    if (!hits.length) continue;
    // One feed listing the route more than once (each service period), or
    // the same route in feeds that copy one another (the same route id):
    // the one that runs most.
    if (hits.every((h) => h.feed === hits[0].feed) || hits.every((h) => h.id === hits[0].id)) return hits.sort((a, b) => service(b.route) - service(a.route))[0];
    return null; // different feeds have it: can't tell which
  }
  return null;
}
// How much a route runs: departures an hour, over the time bands.
const service = (r) => Object.values(r.waits || {}).reduce((s, w) => s + (w ? 60 / w : 0), 0);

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
 * popup and for shading: _freq (a FREQ_CLASSES id; "?" for routes no feed
 * has) and readable timetable fields.
 */
export function annotateRoutes(features, feeds) {
  for (const f of features) {
    const p = f.properties;
    if (p.type !== "route") continue;
    const m = matchRoute(feeds, p);
    p._freq = freqClass(m ? middayWait(m) : NaN);
    if (m) {
      const w = m.route.waits;
      const fmt = (x) => (x === null ? "–" : `${x} min`);
      p["timetable: every"] = `peak ${fmt(w.peak)} · midday ${fmt(w.midday)} · evening ${fmt(w.evening)} · Sat ${fmt(w.saturday)} · Sun ${fmt(w.sunday)}`;
      if (m.route.span) p["timetable: weekdays"] = `${m.route.span[0]}–${m.route.span[1]}`;
      p["timetable: from"] = m.feed.name;
      const source = feedPage(m.feed);
      if (source) p["timetable: source"] = source;
    }
  }
}

/**
 * Where to read about a feed (its provider, licence and source): its page in
 * the Mobility Database, which stays put while agencies' own licence links
 * break; a feed listed by hand (not "mdb-…") links its licence, if any.
 */
export function feedPage(feed) {
  if (/^mdb-\d+$/.test(feed.id || "")) return `https://mobilitydatabase.org/feeds/gtfs/${feed.id}`;
  return /^https?:\/\//i.test(feed.license || "") ? feed.license : null;
}

/**
 * The timetable feeds behind the visible routes, for the map's credits:
 * [{ name, source }] by name, one per feed whose timetable a drawn route
 * matched (annotateRoutes). Takes layers as { style, geojson }.
 */
export function timetableCredits(layers) {
  const out = new Map();
  for (const l of layers) {
    if (!l.style?.visible || !l.geojson) continue;
    for (const f of l.geojson.features) {
      const p = f.properties || {};
      if (p["timetable: from"] && !out.has(p["timetable: from"])) out.set(p["timetable: from"], { name: p["timetable: from"], source: p["timetable: source"] || null });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
