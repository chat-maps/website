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

// Copies of another key, in a language ("brand:en", "brand:zh-Hans") or as its links
// ("brand:wikipedia"), and where it came from: as many kinds as the key, no more.
const COPY = /^(?!language:).*:(?:[a-z]{2}(?:-[A-Za-z]{2,4})?|wikipedia|wikidata)$|^source_ref$/;
const usable = (k) => typeof k === "string" && k && !k.startsWith("_") && !k.startsWith("@") && !k.includes(".") && !SKIP.test(k) && !COPY.test(k);

/** A key's field: its values, as a ;-list. */
const field = (k) => ({
  label: k.replace(/_/g, " "), why: WHY(k), prop: k, classes: "fit", multiple: true, top: 12, popup: false,
  colorBy: `colour by ${k.replace(/_/g, " ")}`, colorByWhy: `the commonest ${k} values each their own colour`, tag: true, partial: true, colors: COLORS, valueColors: VALUE_COLORS,
});

/**
 * The keys that sort these features: on at least MIN_SHARE of them (and
 * MIN_COUNT), with fewer kinds than features, not mostly numbers, nor one
 * the layer's own tags fix (schools: amenity). Commonest first.
 */
export function keysOf(features, layer) {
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
  const need = Math.max(MIN_COUNT, Math.ceil(features.length * MIN_SHARE));
  return [...n].filter(([, e]) => e.count >= need && e.values.size >= 1 && e.values.size < Math.max(2, e.count) && e.numbers < e.count * 0.8)
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([k]) => k);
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
    const keys = ctx.features ? [...new Set([...keysOf(ctx.features, ctx.layer), ...usedBy(ctx.layer)])]
      : ctx.layer ? [...new Set([...usedBy(ctx.layer), ...COMMON.filter((k) => !(k in (ctx.layer.tags || {})))])]
      : ctx.name && usable(ctx.name) ? [ctx.name] : [];
    return Object.fromEntries(keys.map((k) => [k, field(k)]));
  },
  enrich() {},
};
