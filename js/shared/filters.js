// Feature tests for GOB queries, named so they can be built where the reader
// runs: in a worker (js/map/core/gobworker.js), or on the page where there are no
// workers (tests). A query names its test: ["layer", layer, virtualKeys],
// ["named"], ["address", "35"]… (makeFilter).

import { matchTags } from "../gob/index.js";
import { matchRules } from "./rules.js";

/**
 * The house numbers an addr:housenumber value stands for, as typed but
 * lower case: "35", "12B" → ["12b"], "404,406,408" or "404;406" (a list),
 * "404-408" (a range, at most 50: its ends and itself, "404", "408", "404-408", #1019;
 * not what's between, which it doesn't promise).
 */
export function houseNumbers(value) {
  const out = [];
  for (const part of String(value ?? "").toLowerCase().split(/\s*[,;]\s*/)) {
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (range && +range[2] > +range[1] && +range[2] - +range[1] <= 50) out.push(String(+range[1]), String(+range[2]), part.replace(/\s+/g, ""));
    else if (part) out.push(part.replace(/\s+/g, ""));
  }
  return out;
}

/** Tags that say where a feature's others came from, or its ID in an import (tools/goblin-rs/src/lib.rs
 *  is_noise): kept, but nothing's found or sorted by them. */
export const NOISE = /^(?:source|created_by|attribution|import_uuid|(?:source|tiger|nhd|gnis|canvec|geobase|lacounty|yh|osak|massgis):.*|ref:bag.*|(?!(?:.*:)?(?:generator|plant):source$).*:source)$/;
// Tags that say nothing about what a feature is. (Not QA's: a node with just a fixme or
// a note is worth a click, #679.)
const DULL = /^(source|created_by|attribution|type|area|layer|survey:date)(:|$)/;
/** Features worth listing under a click: ones that say what they are. */
export const interesting = (tags) => Object.keys(tags).some((k) => !DULL.test(k) && !NOISE.test(k));

// Layer types: "rel" (relations only) or "nwr" (any).
// A tag value like "<=15" compares numbers instead of matching text. Tags in
// `virtual` aren't OSM's: a plugin tests them after adding its facts
// (js/map/plugins/: interval, the wait between departures from timetables).
export function layerFilter(layer, virtual = []) {
  const plain = {};
  const tests = [];
  for (const [k, v] of Object.entries(layer.tags)) {
    if (virtual.includes(k)) continue;
    const m = typeof v === "string" && v.match(/^(<=|>=|<|>)(\d+(?:\.\d+)?)$/);
    if (m) tests.push([k, m[1], Number(m[2])]);
    else plain[k] = v;
  }
  const tagged = matchTags(plain, layer.types === "rel" ? { types: ["relation"] } : {});
  // layer.not: patterns whose features are left out, [{footway: ["sidewalk"]},
  // {highway: "footway", name: null}] (null: the tag is absent; "*": it's
  // there; "!~swimming": its ;-list, e.g. sport=ice_skating;swimming, hasn't that; "!lake":
  // it's there, and not that: lakes, natural=water without water=, or with water=lake).
  const value = (v) => (v === "*" ? (x) => x !== undefined : v.startsWith("!~") ? (x) => !String(x ?? "").split(";").map((s) => s.trim()).includes(v.slice(2)) : v.startsWith("!") ? (x) => x !== undefined && x !== v.slice(1) : (x) => x === v);
  const not = (layer.not || []).map((p) => Object.entries(p).map(([k, v]) => [k, v === null ? (x) => x === undefined : ((tests) => (x) => tests.some((t) => t(x)))([].concat(v).map(value))]));
  const leftOut = (tags) => not.some((p) => p.every(([k, test]) => test(tags[k])));
  // layer.also: other tag patterns whose features it takes in too
  // ([{amenity: "marketplace"}]); the numeric tests and `not` apply to all.
  // A value "~coffee_shop": its ;-list has that (Dunkin': cuisine=donut;coffee_shop).
  const others = (layer.also || []).map((p) => {
    const lists = Object.entries(p).filter(([, v]) => typeof v === "string" && v.startsWith("~"));
    const m = matchTags(Object.fromEntries(Object.entries(p).filter(([, v]) => !(typeof v === "string" && v.startsWith("~")))), layer.types === "rel" ? { types: ["relation"] } : {});
    if (!lists.length) return m;
    const has = (x, want) => String(x ?? "").split(";").map((s) => s.trim()).includes(want);
    return (tags, type, fid) => m(tags, type, fid) && lists.every(([k, v]) => has(tags[k], v.slice(1)));
  });
  const any = others.length ? (tags, type, fid) => tagged(tags, type, fid) || others.some((m) => m(tags, type, fid)) : tagged;
  // The keys it reads (js/goblin/columns.js reads their columns at once).
  const keys = [...new Set([...Object.keys(plain), ...tests.map(([k]) => k), ...(layer.not || []).flatMap(Object.keys), ...(layer.also || []).flatMap(Object.keys)])];
  // (And where it has others: what it matches, its tags or one of them do, the tests and
  // `not` aside. js/goblin/kinds.js kindsFor.)
  const anyOf = others.length ? [Object.assign((...a) => tagged(...a), { keys: Object.keys(plain), requires: tagged.requires }), ...others.map((m, i) => Object.assign((...a) => m(...a), { keys: Object.keys(layer.also[i]), requires: m.requires }))] : undefined;
  // (requires: what a match must have, tagged's, where nothing else can match.)
  const withKeys = (f) => Object.assign(f, { keys }, anyOf ? { anyOf } : { requires: tagged.requires });
  const match = not.length ? (tags, type, fid) => any(tags, type, fid) && !leftOut(tags) : any;
  if (!tests.length) return withKeys(match === tagged ? (...a) => tagged(...a) : match);
  const cmp = { "<=": (a, b) => a <= b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, ">": (a, b) => a > b };
  return withKeys((tags, type, fid) => match(tags, type, fid) && tests.every(([k, op, n]) => {
    const x = parseFloat(tags[k]);
    return Number.isFinite(x) && cmp[op](x, n);
  }));
}

// The tags a feature's names are in: its name, and the others it goes by
// (Victoria West is "Vic West" locally: loc_name). Each may list several, ";" between.
export const NAME_KEYS = ["name", "alt_name", "loc_name", "short_name", "official_name"];

// Apostrophes go without a space, so "McDonald's" reads as "mcdonalds". Accents go
// from Latin, Greek and Cyrillic letters ("Café" is "cafe"); in other scripts the
// marks are the letters' own, and stay: バス (bus) isn't ハス (lotus), and Hindi's and
// Thai's vowels are marks (issue #335). (tools/goblin-rs/src/themes.rs: the same.)
// Left decomposed (no NFC), and Korean's final consonants as the initial ones they are
// when the next syllable starts (a double one as two), so each step typed is the start
// of the whole: 서, 성, 서우, 서울 (#580). In the middle of a syllable the keyboard shows a
// final consonant that the next vowel makes the next syllable's first.
const ACCENTED = /([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu;
export const HANGUL_FINALS = ["ᄀ", "ᄁ", "ᄀᄉ", "ᄂ", "ᄂᄌ", "ᄂᄒ", "ᄃ", "ᄅ", "ᄅᄀ", "ᄅᄆ", "ᄅᄇ", "ᄅᄉ", "ᄅᄐ", "ᄅᄑ", "ᄅᄒ", "ᄆ", "ᄇ", "ᄇᄉ", "ᄉ", "ᄊ", "ᄋ", "ᄌ", "ᄎ", "ᄏ", "ᄐ", "ᄑ", "ᄒ"]; // U+11A8 to U+11C2
const finals = (s) => s.replace(/[\u11A8-\u11C2]/g, (c) => HANGUL_FINALS[c.charCodeAt(0) - 0x11a8]);
export const norm = (s) => ` ${finals(String(s).normalize("NFKD").replace(ACCENTED, "$1")).toLowerCase().replace(/['’`]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()} `;

/** What's after each apostrophe within a word, where that's a word too (#1438): "Orsay" of
 *  "Musée d'Orsay", which norm has as "dorsay". Not one letter ("Horton's"), nor after an o or
 *  a g: Uzbek's letters ("ko'chasi"), and O'Brien. (goblin-rs words.rs after_apostrophes.) */
export const afterApostrophes = (v) => [...v.matchAll(/(\p{Alphabetic})['’`](?=\p{Alphabetic}{2})/gu)].filter((m) => !/[og]/i.test(m[1])).map((m) => v.slice(m.index + m[0].length));
/** What a name says, for a norm to be looked for in it: its own, then from each word after an
 *  apostrophe on (" musee dorsay  orsay "). */
export const normSaid = (v) => norm(v) + afterApostrophes(v).map(norm).join("");

// Relations that group others (all a line's routes, a lake's parts): their
// members say it better. And ones that aren't a thing on the ground (a
// country's land, a treaty, a country's default speeds and holidays), whose
// boxes span the world: What's here read their shapes for every click (#269).
export const GROUPS = new Set(["network", "route_master", "superroute", "site", "group", "timezone_master", "collection", "watershed", "land_area", "defaults", "treaty"]);
const isBoundary = (tags, type) => type === "relation" && (tags.type === "boundary" || tags.boundary !== undefined);

const FILTERS = {
  layer: layerFilter,
  // One relation or way by id (a place's outline: a city's boundary, a park).
  relation: (id) => (_tags, type, fid) => type === "relation" && fid === id,
  // Several relations by id.
  relations: (ids) => {
    const want = new Set(ids);
    return (_tags, type, fid) => type === "relation" && want.has(fid);
  },
  way: (id) => (_tags, type, fid) => type === "way" && fid === id,
  // Named (by any of its names), or branded, `name` as whole words (js/map/core/data.js findNamed).
  name: (name) => {
    const want = norm(name);
    const says = (v) => typeof v === "string" && normSaid(v).includes(want);
    return (tags) => NAME_KEYS.some((k) => says(tags[k])) || says(tags.brand);
  },
  // Places to pin by name: not streets, stops or crossings (highway=*,
  // transit platforms), creeks or rail lines, nor relations that group
  // others (routes, boundaries).
  named: () => (t, type) => (typeof t.name === "string" || typeof t.brand === "string") && !t.highway && !(t.boundary && !["protected_area", "national_park"].includes(t.boundary)) && !["platform", "stop_position"].includes(t.public_transport) && !(type !== "node" && (t.waterway || t.railway)) && !(type === "relation" && GROUPS.has(t.type)) && !(type === "relation" && ["route", "boundary"].includes(t.type)),
  // Places that could take in what a layer has cut (js/map/core/expand.js):
  // boundaries of one admin level. (A plugin's own kind, ski areas: "rules".)
  containers: (level) => (tags, type) => type === "relation" && tags.boundary === "administrative" && String(tags.admin_level) === String(level),
  // Tags matching rules (js/shared/rules.js), for plugins' own queries (js/map/plugins/).
  rules: (rules) => matchRules(rules),
  // House number `number` ("35", "12b"), or any of a list of them.
  address: (number) => {
    const want = new Set([].concat(number));
    return (tags) => tags["addr:housenumber"] !== undefined && houseNumbers(tags["addr:housenumber"]).some((n) => want.has(n));
  },
  // What's here: the boundaries worth knowing (municipalities down to
  // neighbourhoods; not regions or counties, whose outlines cost too much),
  // and everything else that says what it is, but not the pieces of a
  // building drawn in 3D (building:part), only the building.
  hereBounds: () => (tags, type) => isBoundary(tags, type) && tags.boundary === "administrative" && +tags.admin_level >= 7 && interesting(tags),
  // The same boundaries and parks' (national parks, protected areas), for
  // outlines read from the boundary file (js/shared/boundaries.js).
  hereAreas: () => (tags, type) => isBoundary(tags, type) && interesting(tags) && ((tags.boundary === "administrative" && +tags.admin_level >= 7) || ["national_park", "protected_area"].includes(tags.boundary)),
  hereRest: () => (tags, type) => !isBoundary(tags, type) && !GROUPS.has(tags.type) && (tags["building:part"] ?? "no") === "no" && interesting(tags),
};

/** A query's test from its name and arguments: ["address", "35"]. */
export function makeFilter([name, ...args]) {
  const make = FILTERS[name];
  if (!make) throw new Error(`no filter named "${name}"`);
  return make(...args);
}

// The same function for the same filter, asked again (js/goblin/index.js keeps what a
// filter kept of each chunk it read, for the next query with it): the last few made.
const made = new Map();
export function filterFor(spec) {
  const key = JSON.stringify(spec);
  let f = made.get(key);
  if (f) made.delete(key); else f = makeFilter(spec);
  made.set(key, f);
  if (made.size > 32) made.delete(made.keys().next().value);
  return f;
}
