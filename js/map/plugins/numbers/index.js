// SPDX-License-Identifier: AGPL-3.0-only
// OpenStreetMap tags that are numbers, as number fields: a peak's elevation, a car park's
// spaces. Each tag is a row of NUMBERS, not a plugin of its own: how to read it, and the
// words for it ("highest", "spaces"). A layer gets a row's field once enough of what's drawn
// has a number for it (as the tags plugin finds its keys), or where the row's kinds say it
// belongs before anything is read (car parks: capacity). Its panel can then sort by it,
// filter on it and colour by it; it's in the popup, and first under a thing's name.
//
// (Numbers worked out rather than tagged, a ski area's vertical or a thing's size, are
// their plugins': js/map/plugins/skiarea, size.)

/** A count: "12", "1,200"; null for anything else ("~20", "yes", "10;4"). */
export function countOf(v) {
  const m = /^\s*(\d{1,3}(?:,\d{3})+|\d+)\s*$/.exec(String(v ?? ""));
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

/** Metres: "3954", "3,954", "3954.5", "3954 m"; feet as OSM's wiki allows them, "12972'" or
 *  "12972 ft", in metres; null for anything else ("~3000", "3954;3950"). */
export function metresOf(v) {
  const m = /^\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(m|ft|')?\s*$/i.exec(String(v ?? ""));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return m[2] && m[2] !== "m" && m[2] !== "M" ? Math.round(n * 0.3048 * 10) / 10 : n;
}

// A length as the chat may say it ("3000 m", "10,000 feet"): each unit's metres (js/map/core/where.js).
const METRES = { m: 1, metre: 1, metres: 1, meter: 1, meters: 1, ft: 0.3048, foot: 0.3048, feet: 0.3048, "'": 0.3048 };
/** A rating's stars: "4", "3.5", "4S" (superior: 4); null for anything else. */
export function starsOf(v) {
  const m = /^\s*([1-7](?:\.5)?)\s*S?\s*$/i.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
}
const whole = (v) => Math.round(v).toLocaleString("en");

// Capacity's words by what holds it (shares are of OpenStreetMap's features of that kind
// with capacity, worldwide: taginfo). Issue #6.
export const CAPACITY_KINDS = [
  { match: { amenity: "bicycle_parking" }, one: "space", many: "spaces", why: "capacity: how many bikes it holds; about three quarters of bike parking says" },
  { match: { amenity: "parking" }, one: "space", many: "spaces", why: "capacity: how many cars it holds" },
  { match: { amenity: "charging_station" }, one: "charging point", many: "charging points", why: "capacity: how many vehicles can charge at once; about three quarters of charging stations say" },
  { match: { leisure: "stadium" }, one: "seat", many: "seats", why: "capacity: how many people it seats" },
];

// A layer that asks for exactly these tags ({ amenity: "parking" }, not a list of kinds).
const asks = (layer, match) => Object.entries(match).every(([k, v]) => [].concat(layer?.tags?.[k] ?? []).length === 1 && [].concat(layer.tags[k])[0] === v);
/** Capacity's words for a layer: its kind's, or null. */
export const capacityKindFor = (layer) => CAPACITY_KINDS.find((k) => asks(layer, k.match)) || null;

/**
 * The tags read as numbers. A row: key (the tag), name (its field's), label, why, parse
 * (the tag's text -> a number or null), the field's own words (format, sort, total; for the
 * chat's filters, units: a number's units, each in the field's own, and says: other words
 * that name it with a number, "higher than 3000"; bare: a number said alone is its, "peaks over
 * 3000"), and
 * kinds: the layers it's on before anything is read ([{ tags }]); not: keys of layers it's never on;
 * fact(layer): whether it's the first fact under a thing's name (else always).
 * words(layer): the field
 * for a layer, where its words depend on what the layer shows.
 */
export const NUMBERS = [
  {
    // (Not for buildings: their ground's elevation, as Tokyo's buildings have it, isn't news.)
    key: "ele", name: "elevation", kinds: [{ natural: "peak" }, { natural: "volcano" }, { natural: "saddle" }], not: ["building"],
    words: () => ({ label: "elevation", why: "ele: its height above sea level, in metres", format: (v) => `${whole(v)} m`, sort: "highest", bare: true, units: METRES, says: ["high", "higher", "highest", "tall", "taller", "altitude"] }),
    parse: metresOf,
  },
  {
    key: "capacity", name: "capacity", kinds: CAPACITY_KINDS.map((k) => k.match),
    words: (layer) => {
      const k = capacityKindFor(layer);
      if (!k) return { label: "capacity", why: "capacity: how many it holds", format: whole, sort: "biggest capacity" };
      return { label: "capacity", why: k.why, format: (v) => `${whole(v)} ${v === 1 ? k.one : k.many}`, sort: `most ${k.many}`, total: k.many, bare: true, units: { [k.one]: 1, [k.many]: 1 } };
    },
    parse: countOf,
  },
  // (From a sample of three regions, each on 10%+ of some kind of thing: apartments' storeys
  // 77%, cities' population 89%, steps' count 19%, benches' seats 19%, hotels' stars 10%.
  // Storeys has no kinds: buildings are of many, and get it from what's drawn.)
  {
    // (The first fact only for buildings: a shop in its building's outline isn't news for its "1 storey".)
    key: "building:levels", name: "storeys", kinds: [], fact: (layer) => "building" in (layer?.tags || {}),
    words: () => ({ label: "storeys", why: "building:levels: its storeys above ground", format: (v) => `${whole(v)} ${v === 1 ? "storey" : "storeys"}`, sort: "most storeys", bare: true, units: { storey: 1, storeys: 1, story: 1, stories: 1, floor: 1, floors: 1, level: 1, levels: 1 }, says: ["tall", "taller", "tallest"] }),
    parse: countOf,
  },
  {
    key: "population", name: "population", kinds: [{ place: "city" }, { place: "town" }, { place: "village" }],
    words: () => ({ label: "population", why: "population: how many people live there, as last counted", format: (v) => `${whole(v)} ${v === 1 ? "person" : "people"}`, sort: "biggest", bare: true, units: { people: 1, residents: 1, inhabitants: 1 }, says: ["big", "bigger", "biggest", "larger"] }),
    parse: countOf,
  },
  {
    key: "step_count", name: "steps", kinds: [{ highway: "steps" }],
    words: () => ({ label: "steps", why: "step_count: how many steps", format: (v) => `${whole(v)} ${v === 1 ? "step" : "steps"}`, sort: "most steps", bare: true, units: { step: 1, steps: 1 } }),
    parse: countOf,
  },
  {
    key: "seats", name: "seats", kinds: [{ amenity: "bench" }],
    words: () => ({ label: "seats", why: "seats: how many people it seats", format: (v) => `${whole(v)} ${v === 1 ? "seat" : "seats"}`, sort: "most seats", bare: true, units: { seat: 1, seats: 1, seater: 1, people: 1 } }),
    parse: countOf,
  },
  {
    key: "stars", name: "stars", kinds: [{ tourism: "hotel" }],
    words: () => ({ label: "stars", why: "stars: its official rating", format: (v) => `${v} ${v === 1 ? "star" : "stars"}`, sort: "most stars", bare: true, units: { star: 1, stars: 1, "-star": 1 } }),
    parse: starsOf,
  },
];

// As the tags plugin: on at least MIN_SHARE of what's drawn, and MIN_COUNT.
export const MIN_SHARE = 0.05, MIN_COUNT = 3;

/** The rows these features have numbers for, enough of them. */
export function rowsOf(features) {
  const need = Math.max(MIN_COUNT, Math.ceil(features.length * MIN_SHARE));
  return NUMBERS.filter((r) => { let n = 0; for (const f of features) if (r.parse(f.properties?.[r.key]) !== null && ++n >= need) return true; return false; });
}
const kindOf = (r, layer) => r.kinds.some((m) => asks(layer, m));

const field = (r, layer) => {
  const w = r.words(layer);
  return { ...w, popup: "top", type: "number", fact: r.fact ? r.fact(layer) : true, colorBy: `colour by ${w.label}`, colorByWhy: `lowest ${w.label} light, highest dark` };
};

export default {
  id: "numbers",
  name: "Numbers from tags",
  appliesTo: (layer) => !!layer?.tags,
  // With the features: the rows enough of them have numbers for, and the layer's kind's where
  // any has one (none: no sort, filter or colour that says nothing, where a region doesn't tag
  // it); without: its kind's; with no layer (a field looked up by name): that row's.
  fields: (ctx = {}) => {
    const any = (r) => ctx.features.some((f) => r.parse(f.properties?.[r.key]) !== null);
    const rows = ctx.features ? NUMBERS.filter((r) => rowsOf(ctx.features).includes(r) || (kindOf(r, ctx.layer) && any(r)))
      : ctx.layer ? NUMBERS.filter((r) => kindOf(r, ctx.layer))
      : NUMBERS.filter((r) => r.name === ctx.name);
    return Object.fromEntries(rows.filter((r) => !(r.not || []).some((k) => k in (ctx.layer?.tags || {}))).map((r) => [r.name, field(r, ctx.layer)]));
  },
  // Every row's number kept (whichever rows end up fields: the features decide).
  enrich(features, { set }) {
    for (const f of features) for (const r of NUMBERS) {
      const v = r.parse(f.properties?.[r.key]);
      set(f, r.name, v === null ? undefined : v);
    }
  },
};
