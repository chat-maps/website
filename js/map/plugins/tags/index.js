// SPDX-License-Identifier: AGPL-3.0-only
// Any OpenStreetMap tag as a field (issue #374, a prototype): a layer's
// features' own tags, those that sort them into a few kinds, to colour by
// and filter on ("schools coloured by operator", "only Waterloo Catholic"),
// with no plugin written for each. Its classes are fitted to what's drawn
// (classes: "fit"), the commonest values first.
//
// Which keys: worked out from the layer's features once they're read (ctx.
// features: js/map/plugins/index.js enrichLayer); before that, the ones the layer
// already uses (its colour, its filters) and a few common ones, so a message
// can ask for one on a layer it adds ("schools coloured by operator"). A
// plugin's own field of the same name wins (js/map/plugins/index.js).

import { TAILWIND } from "../../core/colors.js";
import { NOISE } from "../../../shared/filters.js";

const WHY = (k) => `its ${k} tag in OpenStreetMap`;
// A colour each for the commonest values (top 12), apart from each other.
export const COLORS = ["blue", "orange", "green", "red", "purple", "cyan", "pink", "lime", "amber", "indigo", "teal", "fuchsia"].map((h) => TAILWIND[h][600]);
// Values with a colour of their own, as people read them: yes green, no red (designated, a firmer yes: darker).
export const VALUE_COLORS = { yes: TAILWIND.green[600], no: TAILWIND.red[600], designated: TAILWIND.green[800] };
// Keys that name or describe one thing, not a kind of it.
const SKIP = /^(?:name|alt_name|old_name|official_name|short_name|loc_name|int_name|ref|addr|contact|phone|fax|email|website|url|image|wikidata|wikipedia|wikimedia_commons|description|note|fixme|FIXME|source|check_date|survey|opening_hours|start_date|end_date|mapillary|height|ele|population|capacity|building:levels|level|layer|created_by|not:|brand:wikidata|operator:wikidata|network:wikidata|subject:wikidata)(?:$|:)/;
// Before the features are read: keys a message may name.
export const COMMON = ["operator", "operator:type", "denomination", "religion", "cuisine", "brand", "network", "sport", "surface", "access", "fee", "wheelchair", "isced:level", "school", "healthcare", "shop", "amenity", "leisure", "landuse", "building", "highway", "bicycle", "foot", "lit", "smoothness", "condition", "material", "species", "genus", "leaf_type", "leaf_cycle", "information", "parking", "covered", "outdoor_seating", "takeaway", "delivery", "diet:vegetarian", "diet:vegan", "drive_through", "internet_access", "toilets", "seasonal", "theatre:genre", "museum", "artwork_type", "historic", "heritage", "tourism", "attraction", "playground", "dog", "lanes", "maxspeed", "oneway", "service", "railway", "usage", "electrified", "gauge", "power", "voltage", "generator:source", "plant:source"];
export const MIN_SHARE = 0.05, MIN_COUNT = 3;

// Tags worth a filter however few things have them (#1320: 2% of Toronto's restaurants say
// they've vegan food), offered below MIN_SHARE; and by name in a message, however rare. A list,
// as how many have a tag, or how many values it has, doesn't tell these from payment:visa.
// `words`: what people call it, for a tag that says yes or no ("only with showers"); `yes`: its
// values that mean so, if there's more than yes and only; `thing`: usually mapped on its own, so
// "parks with drinking water" is parks and fountains, and only a layer on the map is filtered by it.
const DIETS = ["vegan", "vegetarian", "halal", "kosher"];
export const USEFUL = {
  ...Object.fromEntries(DIETS.map((d) => [`diet:${d}`, { words: [d], food: true }])),
  "diet:gluten_free": { words: ["gluten free"], food: true },
  organic: { words: ["organic"], food: true },
  delivery: { words: ["delivery"] },
  takeaway: { words: ["takeaway", "take away", "takeout", "take out"] },
  drive_through: { words: ["drive through", "drive thru"] },
  outdoor_seating: { words: ["outdoor seating", "patio"], yes: ["yes", "patio", "terrace", "sidewalk", "pedestrian_zone", "garden"] },
  indoor_seating: { words: ["indoor seating"] },
  reservation: { words: ["reservation"], yes: ["yes", "required", "recommended", "only"] },
  highchair: { words: ["highchair", "high chair"] },
  breakfast: { words: ["breakfast"] },
  smoking: { words: ["smoking"], yes: ["yes", "outside", "separated", "isolated", "dedicated"] },
  microbrewery: { words: ["microbrewery"] },
  internet_access: { words: ["wifi", "wi fi", "internet", "internet access"], yes: ["wlan", "yes", "wifi", "terminal", "wired"] },
  air_conditioning: { words: ["air conditioning", "ac"] },
  wheelchair: { words: ["wheelchair", "wheelchair access", "wheelchair accessible"], yes: ["yes", "designated"] },
  toilets: { words: ["toilet", "washroom", "restroom", "bathroom"] },
  "toilets:wheelchair": { words: ["accessible toilet", "accessible washroom", "wheelchair toilet"], yes: ["yes", "designated"] },
  changing_table: { words: ["changing table"] },
  shower: { words: ["shower"], yes: ["yes", "hot", "cold", "only"], thing: true },
  drinking_water: { words: ["drinking water"], thing: true },
  power_supply: { words: ["power supply", "electricity", "electric hookup"], yes: ["yes", "sockets"] },
  bbq: { words: ["bbq", "barbecue"], thing: true },
  swimming_pool: { words: ["swimming pool"], thing: true },
  sauna: { words: ["sauna"], thing: true },
  dog: { words: ["dog"], yes: ["yes", "leashed", "designated"] },
  pets: { words: ["pet"], yes: ["yes", "leashed"] },
  atm: { words: ["atm"], thing: true },
  self_checkout: { words: ["self checkout"] },
  self_service: { words: ["self service"] },
  second_hand: { words: ["second hand"] },
  lit: { words: ["lit", "lighting"], yes: ["yes", "24/7", "automatic"] },
  covered: { words: ["covered"] },
  // (The rest sort things into kinds: in the menu only.)
  ...Object.fromEntries(["access", "fee", "operator", "operator:type", "brand", "network", "cuisine", "sport", "surface", "indoor", "seasonal", "camp_site", "tents", "caravans", "military", "abandoned", "aerodrome:type", "historic", "denomination", "theatre:genre", "museum", "playground"].map((k) => [k, {}])),
};
export const USEFUL_SHARE = 0.005, USEFUL_COUNT = 20;
// Values that don't mean the thing's there, when the values are known.
const NOT_YES = new Set(["no", "none", "limited", "unknown", "bad"]);
const FOOD = { amenity: ["restaurant", "fast_food", "cafe", "bar", "pub", "ice_cream", "food_court"], shop: ["bakery", "deli", "supermarket", "convenience", "butcher"] };
const sellsFood = (tags = {}) => Object.entries(FOOD).some(([k, vs]) => [tags[k]].flat().some((v) => vs.includes(v)));

// Copies of another key, in a language ("brand:en", "brand:zh-Hans") or as its links
// ("brand:wikipedia"), and where it came from: as many kinds as the key, no more.
const COPY = /^(?!language:).*:(?:[a-z]{2}(?:-[A-Za-z]{2,4})?|wikipedia|wikidata)$|^source_ref$/;
const usable = (k) => typeof k === "string" && k && !k.startsWith("_") && !k.startsWith("@") && !k.includes(".") && !SKIP.test(k) && !NOISE.test(k) && !COPY.test(k);

/** A key's field: its values, as a ;-list. With `yes`, a tag asked for by its `words`
 *  (js/map/core/where.js); `before`: said right before the thing too ("vegan restaurants"). */
const field = (k, layer) => ({
  ...(USEFUL[k]?.words ? { words: USEFUL[k].words, yes: USEFUL[k].yes || ["yes", "only"], notYes: NOT_YES, before: !!USEFUL[k].food && sellsFood(layer?.tags) } : {}),
  label: k.replace(/_/g, " "), why: WHY(k), prop: k, classes: "fit", multiple: true, top: 12, popup: false,
  colorBy: `colour by ${k.replace(/_/g, " ")}`, colorByWhy: `the commonest ${k} values each their own colour`, tag: true, partial: true, colors: COLORS, valueColors: VALUE_COLORS,
});

/**
 * The keys that sort these features: on at least MIN_SHARE of them (and
 * MIN_COUNT), with fewer kinds than features, not mostly numbers, nor one
 * the layer's own tags fix (schools: amenity). Commonest first.
 */
export const keysOf = (features, layer) => keysIn(features, layer).keys;

/** keysOf's; and the useful ones on fewer (USEFUL): `rare`, to filter on, and `few`, on fewer
 *  still, only for a message that names them. */
export function keysIn(features, layer) {
  const fixed = new Set(Object.keys(layer?.tags || {}));
  const n = new Map();
  for (const f of features) for (const [k, v] of Object.entries(f.properties || {})) {
    if (fixed.has(k) || !usable(k) || typeof v !== "string" || !v.trim()) continue;
    let e = n.get(k);
    if (!e) n.set(k, (e = { count: 0, values: new Set(), numbers: 0 }));
    e.count++;
    if (e.values.size <= features.length) e.values.add(v);
    if (/^-?\d+(?:\.\d+)?$/.test(v)) e.numbers++;
  }
  const need = Math.max(MIN_COUNT, Math.ceil(features.length * MIN_SHARE)), rare = Math.max(MIN_COUNT, Math.min(USEFUL_COUNT, Math.ceil(features.length * USEFUL_SHARE)));
  const ranked = [...n].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
  const sorts = (e) => e.values.size < Math.max(2, e.count) && e.numbers < e.count * 0.8;
  const keys = ranked.filter(([, e]) => e.count >= need && sorts(e)).map(([k]) => k), had = new Set(keys);
  const useful = ranked.filter(([k]) => USEFUL[k] && !had.has(k));
  const offered = useful.filter(([, e]) => e.count >= rare && sorts(e)).map(([k]) => k);
  return { keys, rare: offered, few: useful.filter(([k]) => USEFUL[k].words && !offered.includes(k)).map(([k]) => k) };
}

// The keys a layer already uses: its colour and its filters.
const usedBy = (layer) => {
  const keys = [layer?.style?.colorBy, ...(layer?.where || []).map((w) => w.field)].filter((k) => typeof k === "string" && k.startsWith("tags.")).map((k) => k.slice(5));
  return keys.filter(usable);
};

export default {
  id: "tags",
  name: "OpenStreetMap tags",
  appliesTo: (layer) => !!layer?.tags,
  // With the features: theirs (and the layer's own); without: the layer's and the common ones; with no layer (a field looked up by key): its key's.
  fields: (ctx = {}) => {
    if (ctx.features) {
      const { keys, rare, few } = keysIn(ctx.features, ctx.layer), low = new Set([...rare, ...few]);
      const used = usedBy(ctx.layer).filter((k) => !low.has(k) || ctx.layer.style?.colorBy === `tags.${k}`), all = [...new Set([...keys, ...used])];
      // (Rare ones: to filter on, not to colour by, nearly all of it grey.)
      const more = [...rare.map((k) => [k, {}]), ...few.map((k) => [k, { unlisted: true }])].filter(([k]) => !all.includes(k));
      return Object.fromEntries([...all.map((k) => [k, field(k, ctx.layer)]), ...more.map(([k, o]) => [k, { ...field(k, ctx.layer), colorBy: undefined, ...o }])]);
    }
    const keys = ctx.layer ? [...new Set([...usedBy(ctx.layer), ...[...COMMON, ...Object.keys(USEFUL).filter((k) => USEFUL[k].words && !USEFUL[k].thing)].filter((k) => !(k in (ctx.layer.tags || {})))])]
      : ctx.name && usable(ctx.name) ? [ctx.name] : [];
    return Object.fromEntries(keys.map((k) => [k, field(k, ctx.layer)]));
  },
  enrich() {},
};
