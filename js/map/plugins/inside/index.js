// What's inside an area, gathered onto it: a park's playground, toilets,
// drinking water, dog park and pitches; a playground's swings and slides.
// OpenStreetMap maps these as their own features inside the park or
// playground, rarely as tags on it, so a second query, for the area's
// contents, finds them. Issue #6.
//
// One table, by the tags a layer asks for: adding a kind of area is a row,
// and each of its contents is a rule and a way to name what matched.

import { boxesOver } from "../../core/near.js";
import { inArea } from "../../../shared/area.js";
import { esc } from "../../core/featureinfo.js";
import { matchRules } from "../../../shared/rules.js";

// A pitch by its (first) sport: "tennis court", "soccer field"; "pitch" when it doesn't say.
const COURTS = new Set(["tennis", "basketball", "volleyball", "beachvolleyball", "padel", "pickleball", "netball", "badminton", "squash", "handball"]);
const SPORT_NAMES = { soccer: "soccer field", baseball: "baseball diamond", softball: "softball diamond", american_football: "football field", canadian_football: "football field", beachvolleyball: "beach volleyball court", multi: "multi-sport court", table_tennis: "ping pong table", boules: "boules court", skateboard: "skate park", bmx: "BMX track", shuffleboard: "shuffleboard court", running: "running track", athletics: "running track", cricket_nets: "cricket nets", golf: "putting green" };
export function pitchName(tags) {
  const s = String(tags.sport || "").split(";")[0].trim();
  if (!s) return "pitch";
  return SPORT_NAMES[s] || `${s.replace(/_/g, " ")} ${COURTS.has(s) ? "court" : "field"}`;
}

// Playground equipment (playground=*), as people say it.
const EQUIPMENT_NAMES = { swing: "swings", basketswing: "basket swing", climbingframe: "climbing frame", splash_pad: "splash pad", springy: "spring rider", structure: "play structure", sandpit: "sandpit", zipwire: "zipline", aerialrotator: "spinner", spinner: "spinner", roundabout: "merry-go-round", playhouse: "playhouse", balancebeam: "balance beam", climbing_wall: "climbing wall", rope_traverse: "rope traverse", seesaw: "seesaw", slide: "slide", zipline: "zipline", trampoline: "trampoline", tunnel_tube: "tunnel", water: "water play", sledding: "sledding hill" };
export const equipmentName = (tags) => EQUIPMENT_NAMES[tags.playground] || String(tags.playground).replace(/_/g, " ");

// A shop by its kind, as people say it: "clothes shop", "supermarket".
const SHOP_NAMES = { supermarket: "supermarket", department_store: "department store", hairdresser: "hairdresser", beauty: "beauty salon", optician: "optician", jewelry: "jewellery shop", mobile_phone: "phone shop", vacant: "empty unit", convenience: "convenience store", chemist: "pharmacy", pharmacy: "pharmacy", nutrition_supplements: "supplements shop" };
export const shopName = (tags) => {
  const v = String(tags.shop).split(";")[0].replace(/_/g, " ");
  return SHOP_NAMES[tags.shop] || (/\b(store|shop|centre|center|outlet)$/.test(v) ? v : `${v} shop`);
};
const FOOD_NAMES = { fast_food: "fast-food place", restaurant: "restaurant", cafe: "café", food_court: "food court", ice_cream: "ice cream place" };
const plural = (name, n) => (n > 1 ? `${n} ${name.endsWith("s") ? name : `${name}s`}` : name);

// A mall's: how many shops, the commonest kinds, then the rest ("100 shops (12 clothes shops,
// 8 shoe shops…) · 16 fast-food places · ATM").
export function describeMall(things) {
  const shops = things.filter((t) => t.shop);
  const kinds = new Map();
  for (const t of shops) kinds.set(t.name, (kinds.get(t.name) || 0) + 1);
  const top = [...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = top.slice(0, 5).map(([name, n]) => plural(name, n)).join(", ");
  const head = shops.length ? `${shops.length} shop${shops.length > 1 ? "s" : ""} (${shown}${top.length > 5 ? "…" : ""})` : "";
  return [head, describe(things.filter((t) => !t.shop))].filter(Boolean).join(" · ");
}

// Each kind: the areas (layer tags), what to look for inside, and what to call each thing found.
// count: say how many ("2 tennis courts"), where there may well be several.
export const KINDS = [
  {
    match: { leisure: "park" },
    label: "has",
    none: "nothing mapped inside",
    contents: [
      { rules: [{ leisure: "playground" }], name: () => "playground" },
      { rules: [{ amenity: "toilets" }], name: () => "toilets" },
      { rules: [{ amenity: "drinking_water" }], name: () => "drinking water" },
      { rules: [{ leisure: "dog_park" }], name: () => "dog park" },
      { rules: [{ leisure: "pitch" }], name: pitchName, count: true },
      { rules: [{ leisure: "swimming_pool", access: { not: ["private", "no"] } }], name: () => "pool" },
      { rules: [{ leisure: "picnic_table" }, { leisure: "firepit" }, { amenity: "bbq" }], name: (t) => (t.amenity === "bbq" ? "barbecue" : t.leisure === "firepit" ? "fire pit" : "picnic tables") },
    ],
    why: "the playgrounds, toilets, drinking water, dog parks, pitches, pools and picnic spots OpenStreetMap has inside it",
  },
  {
    // Issue #156: a mall's shops are mapped as their own features inside it.
    match: { shop: "mall" },
    label: "has",
    none: "no shops mapped inside",
    contents: [
      { rules: [{ amenity: Object.keys(FOOD_NAMES) }], name: (t) => FOOD_NAMES[t.amenity], count: true },
      { rules: [{ shop: "*" }], name: shopName, count: true, shop: true },
      { rules: [{ amenity: "atm" }], name: () => "ATM", count: true },
      { rules: [{ amenity: "toilets" }], name: () => "toilets" },
      { rules: [{ amenity: "cinema" }], name: () => "cinema" },
    ],
    describe: describeMall,
    why: "the shops, food, ATMs and toilets OpenStreetMap has inside it, each mapped on its own",
  },
  {
    match: { leisure: "playground" },
    label: "has",
    none: "no equipment mapped",
    contents: [{ rules: [{ playground: "*" }], name: equipmentName }],
    why: "the equipment OpenStreetMap has inside it, each piece mapped on its own (playground=swing, slide…)",
  },
];

const asksFor = (layer, kind) => Object.entries(kind.match).every(([k, v]) => [].concat(layer?.tags?.[k] ?? []).length === 1 && [].concat(layer.tags[k])[0] === v);
export const kindFor = (layer) => (layer?.tags ? KINDS.find((k) => asksFor(layer, k)) || null : null);

// A point standing for a thing found inside: a point's own, else the middle of its outline's corners.
export function pointFor(g) {
  if (!g) return null;
  if (g.type === "Point") return g.coordinates;
  const ring = g.type === "Polygon" ? g.coordinates[0] : g.type === "MultiPolygon" ? g.coordinates[0][0] : g.type === "LineString" ? g.coordinates : g.type === "MultiPoint" ? g.coordinates : null;
  if (!ring?.length) return null;
  const pts = g.type === "Polygon" || g.type === "MultiPolygon" ? ring.slice(0, -1) : ring;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";

/** What's inside each area: Map of feature -> [{ name, count }…], from the things found (features with tags in properties). */
export function contentsOf(areas, found, kind) {
  const steps = contentsSteps(areas, found, kind);
  for (;;) { const { done, value } = steps.next(); if (done) return value; }
}
// The same, pausing (yield) every few hundred things or areas, for enrich to let the page
// draw and answer: Ontario's 44,500 parks and 199,000 things are a second's work (#959).
const STEP = 500;
function* contentsSteps(areas, found, kind) {
  const tests = kind.contents.map((c, order) => ({ ...c, order, test: matchRules(c.rules) }));
  // In the table's order: what people look for first (a playground) before what's merely there (picnic tables).
  const things = [];
  for (const [i, f] of found.entries()) {
    if (i % STEP === 0) yield;
    const c = tests.find((t) => t.test(f.properties));
    const pt = c && pointFor(f.geometry);
    if (pt) things.push({ f, pt, name: c.name(f.properties), count: !!c.count, order: c.order, ...(c.shop ? { shop: true } : {}) });
  }
  things.sort((a, b) => a.order - b.order);
  yield;
  // By longitude, for each area's: only those in its box are tested against its outline
  // (Toronto's parks: 2,245 outlines, 10,877 things, 24 million tests otherwise).
  // (Their points as plain numbers, in that order: quicker to sort and go through.)
  const lons = Float64Array.from(things, (t) => t.pt[0]);
  const byX = Uint32Array.from(things, (t, i) => i).sort((i, j) => lons[i] - lons[j]);
  const xs = Float64Array.from(byX, (i) => lons[i]), ys = Float64Array.from(byX, (i) => things[i].pt[1]);
  const first = (x) => { let lo = 0, hi = xs.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (xs[mid] < x) lo = mid + 1; else hi = mid; } return lo; };
  const out = new Map();
  for (const [i, a] of areas.entries()) {
    if (i % STEP === 0) yield;
    if (!isArea(a.geometry)) continue;
    const outline = [a.geometry];
    let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const ring of a.geometry.type === "Polygon" ? a.geometry.coordinates : a.geometry.coordinates.flat()) for (const p of ring) {
      if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1];
    }
    const hits = [];
    for (let k = first(w); k < xs.length && xs[k] <= e; k++) {
      if (ys[k] < s || ys[k] > n) continue;
      const i = byX[k], t = things[i];
      // (Not itself: a playground layer's playgrounds aren't each other's contents, but a park inside a park could be.)
      if (t.f !== a && t.f.properties["@id"] !== a.properties["@id"] && inArea(t.pt, outline)) hits.push(i);
    }
    out.set(a, hits.sort((i, j) => i - j).map((i) => things[i])); // (in the table's order, as before)
  }
  return out;
}

// Runs steps (a generator) to its end, SLICE ms at a time, the page's own work between: its value.
// (By a message, not setTimeout: a background tab's timers run once a second.)
const SLICE = 40;
const pause = () => new Promise((r) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); r(); };
  port2.postMessage(0);
});
async function inSlices(steps, signal) {
  for (;;) {
    const until = performance.now() + SLICE;
    do { const { done, value } = steps.next(); if (done) return value; } while (performance.now() < until);
    await pause();
    signal?.throwIfAborted();
  }
}

// "playground · toilets · 2 tennis courts": each name once, how many where it says to count.
export function describe(things) {
  const n = new Map();
  for (const t of things) n.set(t.name, { count: t.count, n: (n.get(t.name)?.n || 0) + 1 });
  return [...n].map(([name, { count, n: k }]) => (count && k > 1 ? `${k} ${name.endsWith("s") ? name : `${name}s`}` : name)).join(" · ");
}

// The box around the areas, no bigger than the layer's box with a margin: their contents are inside them.
// Each area's own box (not one round them all: Utah's ski areas', all of Utah, #288),
// kept to a little past the layer's box.
function searchBox(areas, bbox) {
  const mx = (bbox[2] - bbox[0]) * 0.25, my = (bbox[3] - bbox[1]) * 0.25;
  const boxes = areas.map((a) => {
    let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of (a.geometry.type === "Polygon" ? a.geometry.coordinates : a.geometry.coordinates.flat()).flat()) {
      w = Math.min(w, p[0]); s = Math.min(s, p[1]); e = Math.max(e, p[0]); n = Math.max(n, p[1]);
    }
    return [Math.max(w, bbox[0] - mx), Math.max(s, bbox[1] - my), Math.min(e, bbox[2] + mx), Math.min(n, bbox[3] + my)];
  }).filter((b) => b[0] <= b[2] && b[1] <= b[3]);
  return boxes.length ? boxesOver(boxes) : [];
}

const fields = (k) => ({
  // Each kind of thing once, for the breakdown ("8 playground · 5 toilets · 3 nothing mapped inside").
  has: { label: k.label, none: k.none, why: k.why, popup: false, classes: "fit", multiple: true, top: 10, breakdown: true, breakdownWhy: `how many have each: ${k.why}` },
  // In words, with counts: the row's fact and the popup's. Not a filter: "has" is the one to filter by.
  inside: { label: "inside", why: k.why, popup: "end", fact: true, format: (v) => esc(v), filter: false },
});

export default {
  id: "inside",
  name: "What's inside",
  busy: "finding what's inside each",
  appliesTo: (layer) => !!kindFor(layer),
  fields: (ctx = {}) => fields(kindFor(ctx.layer) || KINDS[0]),
  async enrich(features, { bbox, layer, osm, set, signal }) {
    const kind = kindFor(layer);
    const areas = features.filter((f) => isArea(f.geometry));
    if (!kind || !areas.length || !osm) return;
    const boxes = searchBox(areas, bbox);
    const found = boxes.length ? await osm(boxes, kind.contents.flatMap((c) => c.rules)) : [];
    for (const [a, things] of await inSlices(contentsSteps(areas, found, kind), signal)) {
      set(a, "has", things.length ? [...new Set(things.map((t) => t.name))].join(";") : undefined);
      set(a, "inside", things.length ? (kind.describe || describe)(things) : undefined);
    }
    return { stats: { inside: found.length } };
  },
};
