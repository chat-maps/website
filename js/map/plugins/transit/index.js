// How often transit routes run, from GTFS timetables (js/map/plugins/transit/gtfs.js):
// each route's midday wait and its frequency class, the timetable rows of
// its popup, and the feeds to credit. "Frequent" layers keep to a wait
// (their tag interval=<=15, tested here, not in the worker).

import { FREQ_CLASSES, loadTransit, matchRoute, freqClass, feedPage } from "./gtfs.js";
import { esc, link } from "../../core/featureinfo.js";

const GTFS = "from GTFS timetables, not OpenStreetMap";
const fmt = (x) => (x === null ? "–" : `${x} min`);
// "every" while the timetables are still on their way (see enrich).
const PENDING = "…";
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

// A route's facts from the timetables: { field: value }; undefined clears one.
function factsOf(feeds, p) {
  const m = matchRoute(feeds, p);
  const midday = m ? m.route.waits.midday : NaN;
  const facts = { wait: m ? midday ?? Infinity : NaN, freq: freqClass(midday), every: undefined, weekdays: undefined, from: undefined, source: undefined };
  if (!m) return facts;
  const w = m.route.waits;
  facts.every = `peak ${fmt(w.peak)} · midday ${fmt(w.midday)} · evening ${fmt(w.evening)} · Sat ${fmt(w.saturday)} · Sun ${fmt(w.sunday)}`;
  if (m.route.span) facts.weekdays = `${m.route.span[0]}–${m.route.span[1]}`;
  facts.from = m.feed.name;
  facts.source = feedPage(m.feed) || undefined;
  return facts;
}

export default {
  id: "transit",
  name: "Transit timetables",
  appliesTo: (layer) => layer.tags?.type === "route",
  virtualTags: { interval: "wait" },
  fields: {
    // Minutes between departures at weekday midday; Infinity: none then; NaN: no timetable.
    wait: { label: "midday wait", popup: false },
    freq: {
      label: "frequency",
      why: "how often it runs at weekday midday, from GTFS timetables",
      popup: false,
      classes: FREQ_CLASSES.map((c) => ({ value: c.id, label: c.label, color: c.color, widen: c.widen })),
      missing: "?",
      colorBy: "shade by frequency",
      colorByWhy: "darker for routes that run more often at weekday midday, from GTFS timetables (grey where there are none)",
      order: "classes",
    },
    every: { label: "every", popup: "top", why: GTFS, format: (v) => (v === PENDING ? `<span class="muted">loading timetable…</span>` : /\d/.test(v || "") && esc(v)) },
    // GTFS counts past midnight as 24:00, 25:00…: show the clock time.
    weekdays: { label: "weekdays", popup: "top", why: `first and last departures, ${GTFS}`, format: (v) => v && esc(v.replace(/\b(2[4-9]|3\d):/g, (_, h) => `${String(h - 24).padStart(2, "0")}:`)) },
    // Whose timetable it is (they ask for credit), linked to the feed's page.
    from: { label: "timetable", popup: "top", why: "the GTFS feed the times come from, linked to its page in the Mobility Database (provider, licence, source)", format: (v, p) => v && (p["_transit.source"] ? link(p["_transit.source"], v) : esc(v)) },
    source: { popup: false },
    // Who runs it, from OSM: to keep or hide one ("drop amtrak", "only TARTA").
    operator: { label: "operator", why: "who runs the route: its operator tag in OpenStreetMap, else its network", popup: false, value: (p) => p.operator || p.network, classes: "fit", top: 12, multiple: true },
  },
  async enrich(features, { bbox, set, layer }) {
    const routes = features.filter((f) => f.properties.type === "route");
    const put = (f, facts) => { for (const [k, v] of Object.entries(facts)) set(f, k, v); };
    // A layer kept to a wait ("frequent bus routes"), coloured by a field or
    // filtered by one waits for the timetables. Else it's drawn first, and the
    // facts follow (js/main.js laterFacts): its popups say they're loading.
    // (So does one whose routes have no IDs to put the facts on by.)
    if (layer?.tags?.interval !== undefined || layer?.style?.colorBy || layer?.where?.length || routes.some((f) => f.properties["@id"] === undefined)) {
      const feeds = await loadTransit(bbox).catch(() => []);
      for (const f of routes) put(f, factsOf(feeds, f.properties));
      return { stats: { gtfsFeeds: feeds.map((f) => f.id) } };
    }
    for (const f of routes) set(f, "every", PENDING);
    const later = loadTransit(bbox).catch(() => []).then((feeds) => new Map(routes.map((f) => [ref(f), factsOf(feeds, f.properties)])));
    return { later };
  },
  credit(features) {
    const out = new Map();
    for (const f of features) {
      const p = f.properties || {};
      if (p["_transit.from"] && !out.has(p["_transit.from"])) out.set(p["_transit.from"], { group: "Timetables", name: p["_transit.from"], url: p["_transit.source"] || null });
    }
    return [...out.values()];
  },
};
