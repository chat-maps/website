// A stand-in for an unnamed thing's name: its brand, house name, address or
// ref where it has one, else the named area it's inside (a playground in
// "Argyle Park"), else the streets it's near ("near King Street & Weber
// Street", issue #63). Shown in italics, so it isn't taken for an OSM name.
// Issue #158.
//
// For points and areas of any layer from OpenStreetMap, but not lines (a path
// runs through many parks). The kinds of area that name others aren't named
// after what they're in (an unnamed park in "Huron Village" isn't Huron
// Village), only by the streets they're near. And a thing with no address in
// a mall says it's in the mall, with the mall's address (issue #156).

import { inArea } from "../../core/area.js";
import { areaOf, boxOf } from "../../core/adjoin.js";
import { esc } from "../../core/featureinfo.js";
import { matchRules } from "../../core/rules.js";
import { pointFor } from "../inside/index.js";
import { streetsNearAll } from "../../core/streets.js";
import { boxesAround } from "../../core/near.js";

// Best first: a park or a school says where a thing is better than a
// shopping centre does, and that better than a subdivision (landuse=residential
// names are sometimes a whole subdivision's).
export const CONTAINERS = [
  { rules: [{ leisure: "park" }], kind: "park" },
  { rules: [{ amenity: "school" }], kind: "school" },
  { rules: [{ leisure: "nature_reserve" }], kind: "nature reserve" },
  { rules: [{ amenity: "community_centre" }, { amenity: "place_of_worship" }, { landuse: "religious" }], kind: "community centre" },
  { rules: [{ leisure: "resort" }, { leisure: "water_park" }, { tourism: "camp_site" }, { tourism: "caravan_site" }], kind: "resort or campground" },
  { rules: [{ shop: "mall" }, { landuse: "retail" }], kind: "shopping centre" },
  { rules: [{ landuse: "residential" }], kind: "residential area" },
];
const RULES = CONTAINERS.flatMap((c) => c.rules);
const isContainer = matchRules(RULES);
// (The query: only named ones.)
const NAMED_RULES = RULES.map((r) => ({ ...r, name: "*" }));

const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const isLine = (g) => g?.type === "LineString" || g?.type === "MultiLineString";
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** What it says about itself in place of a name: brand, house name, address or ref; else null. */
export function ownStandIn(p) {
  const address = text(p["addr:housenumber"]) && text(p["addr:street"]) ? `${p["addr:housenumber"].trim()} ${p["addr:street"].trim()}` : null;
  return text(p.brand) || text(p["addr:housename"]) || address || text(p.ref);
}

/** Whether a feature needs a stand-in found round it: unnamed, saying nothing else, not a line. */
const wantsOne = (f) => !text(f.properties.name) && !ownStandIn(f.properties) && !isLine(f.geometry) && !!pointFor(f.geometry);
/** Whether a feature gets a stand-in from what it's in: as wantsOne, and not itself a kind of area that names others. */
export const wantsContainer = (f) => wantsOne(f) && !isContainer(f.properties);

/**
 * The named area each thing is inside: Map of feature -> { name, kind, ref },
 * by CONTAINERS' order, then the smallest.
 */
export function containersOf(things, found) {
  const tests = CONTAINERS.map((c, order) => ({ ...c, order, test: matchRules(c.rules) }));
  const areas = found.flatMap((f) => {
    const c = isArea(f.geometry) && text(f.properties.name) && tests.find((t) => t.test(f.properties));
    return c ? [{ f, c, g: [f.geometry], size: areaOf(f.geometry), box: boxOf(f.geometry) }] : []; // g: one array, indexed once (issue #174)
  }).sort((a, b) => a.c.order - b.c.order || a.size - b.size);
  const out = new Map();
  for (const t of things) {
    const pt = pointFor(t.geometry);
    if (!pt) continue;
    const [x, y] = pt;
    const a = areas.find((a) => a.box[0] <= x && x <= a.box[2] && a.box[1] <= y && y <= a.box[3] && a.f.properties["@id"] !== t.properties["@id"] && inArea(pt, a.g));
    if (a) out.set(t, { name: text(a.f.properties.name), kind: a.c.kind, ref: ref(a.f) });
  }
  return out;
}

const addressOf = (p) => (text(p["addr:housenumber"]) && text(p["addr:street"]) ? `${p["addr:housenumber"].trim()} ${p["addr:street"].trim()}` : null);
const isMall = matchRules([{ shop: "mall" }]);
const NAMED_MALLS = [{ shop: "mall", name: "*" }];

// A mall as said after "in": "Fairview Park mall", where its name alone
// could be a park's; "Stanley Park Mall", "Market Square" as they are.
const MALL_WORDS = /\b(mall|centre|center|plaza|square|shops|shoppes|market|galleria|outlets?|place|commons|crossing|town centre|marketplace|arcade)\b/i;
export const mallPhrase = (name) => (MALL_WORDS.test(name) ? name : `${name} mall`);

/**
 * The named mall each thing with no address of its own is in (issue #156):
 * Map of feature -> { name, ref, address }, the smallest. Shops in malls
 * rarely have an address: the mall says where they are.
 */
export function mallsOf(things, found) {
  const malls = found.filter((f) => isArea(f.geometry) && text(f.properties.name) && isMall(f.properties))
    .map((f) => ({ f, g: [f.geometry], size: areaOf(f.geometry), box: boxOf(f.geometry) })).sort((a, b) => a.size - b.size);
  const out = new Map();
  if (!malls.length) return out;
  for (const t of things) {
    if (addressOf(t.properties) || isMall(t.properties) || isLine(t.geometry)) continue;
    const pt = pointFor(t.geometry);
    if (!pt) continue;
    const [x, y] = pt;
    const m = malls.find((m) => m.box[0] <= x && x <= m.box[2] && m.box[1] <= y && y <= m.box[3] && m.f.properties["@id"] !== t.properties["@id"] && inArea(pt, m.g));
    if (m) out.set(t, { name: text(m.f.properties.name), ref: ref(m.f), address: addressOf(m.f.properties) });
  }
  return out;
}

// A layer this much lines is one of lines: what its others are in, looked up once drawn (enrich).
const LINE_LAYER = 0.9;

// Metres round each thing looked in: the areas they're in reach past them.
const MARGIN = 220;

const WHY = "the named park, school or other area it's in: it has no name of its own in OpenStreetMap";

export default {
  id: "within",
  name: "What it's in",
  busy: "finding what each is in",
  // Layers from OpenStreetMap (not a plugin's own features: census areas, a sheet's rows).
  appliesTo: (layer) => !!layer?.tags && !layer.source,
  fields: () => ({
    // In a mall, with no address of its own: where it is, the panel's first fact ("in Fairview Park").
    mall: { label: "in", why: "the mall it's in: it has no address of its own in OpenStreetMap", popup: "top", fact: true, filter: false, value: (p) => (typeof p["_within.mall"] === "string" ? `in ${mallPhrase(p["_within.mall"])}` : undefined), format: (v, p) => esc(mallPhrase(p["_within.mall"])) },
    // (Not the panel's address fact: "in Fairview Park" says it there.)
    mallAddress: { label: "mall's address", why: "the mall's: it has no address of its own in OpenStreetMap", popup: "top", filter: false, format: (v) => esc(v) },
    near: { label: "near", why: "the nearest streets: it has no name of its own in OpenStreetMap, nor a named area round it", popup: "end", filter: false },
    in: { label: "in", why: WHY, popup: "end", filter: false, format: (v, p) => `${esc(v)}${p["_within.kind"] === "school" ? " (school grounds: may be closed to the public in school hours)" : ""}` },
  }),
  // A stand-in for its name (js/plugins/index.js): labelled, and listed, in italics.
  standInOf: (p) => {
    if (text(p.name)) return null;
    const own = ownStandIn(p);
    if (own) return { name: own };
    if (typeof p["_within.in"] === "string") return { name: p["_within.in"], ref: p["_within.ref"] };
    // Only in the panel, after the others: its streets are on the map already.
    return typeof p["_within.near"] === "string" ? { name: `near ${p["_within.near"]}`, near: true } : null;
  },
  // streets: streetsNearAll's stand-in, for tests.
  async enrich(features, { osm, set, signal, streets = streetsNearAll }) {
    const things = features.filter(wantsContainer);
    // (And those with no address, named or not, for the mall they may be in.)
    const placeless = features.filter((f) => !addressOf(f.properties) && !isLine(f.geometry) && pointFor(f.geometry));
    // What each is in, as facts: Map of feature -> { in, kind, ref, mall, mallAddress }.
    const lookUp = async () => {
      // Looked for only round each one, not in a box round them all: a box round
      // Utah's ski areas is all of Utah (issue #277). Those wanting a name want any
      // named container; the rest only a mall.
      const named = new Set(things);
      const others = placeless.filter((f) => !named.has(f));
      const near = (fs, rules) => (fs.length && osm ? osm(boxesAround(fs.map((f) => pointFor(f.geometry)), MARGIN), rules) : []);
      const [some, malls] = await Promise.all([near(things, NAMED_RULES), near(others, NAMED_MALLS)]);
      const found = [...new Map([...some, ...malls].map((f) => [ref(f), f])).values()];
      const facts = new Map();
      const of = (t) => facts.get(t) || facts.set(t, {}).get(t);
      for (const [t, c] of containersOf(things, found)) Object.assign(of(t), { in: c.name, kind: c.kind, ref: c.ref });
      for (const [t, m] of mallsOf(placeless, found)) {
        if (m.address) of(t).mallAddress = m.address;
        // (Not said again where it's named after the mall: "Fairview Park", in Fairview Park.)
        if (facts.get(t)?.ref !== m.ref) of(t).mall = m.name;
      }
      return { facts, found: found.length };
    };
    // The rest by their streets, once the layer is drawn (the basemap's tiles round them).
    const byStreets = (facts) => {
      const rest = features.filter((f) => wantsOne(f) && !facts.get(f)?.in);
      return rest.length ? streets(rest.map((f) => pointFor(f.geometry)), { signal }).then((near) => new Map([...near].map(([i, s]) => [ref(rest[i]), { near: s.replace(/^near /, "") }])), () => new Map()) : null;
    };
    // A layer of lines (driveways): what its few points and areas are in (a
    // driveway drawn as a node: 22 of Ottawa's 23,617, whose parks are 4 MB)
    // once it's drawn, with the streets, not before.
    const lines = features.filter((f) => isLine(f.geometry)).length;
    if (lines >= LINE_LAYER * features.length) {
      if (!things.length && !placeless.length) return { stats: {} };
      const later = lookUp().then(async ({ facts }) => {
        const out = new Map([...facts].map(([t, c]) => [ref(t), c]));
        for (const [r, c] of (await byStreets(facts)) || []) out.set(r, { ...out.get(r), ...c });
        return out;
      }, () => new Map());
      return { stats: {}, later };
    }
    const { facts, found } = await lookUp();
    for (const [t, c] of facts) for (const [k, v] of Object.entries(c)) set(t, k, v);
    const later = byStreets(facts);
    return { stats: { within: found }, ...(later ? { later } : {}) };
  },
};
