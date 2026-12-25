// A rule-based reader for short map requests ("parks and schools in Guelph",
// "make the bus routes thicker", "remove the schools"). It turns a message
// into an {area, actions} reply for applyActions (js/map/core/spec.js), or returns null
// when any word of it is unaccounted for: the app then says so and suggests
// what its words might mean (js/map/core/interpret.js).
// Instant and predictable, but only for the kinds of requests it knows.

import { spotThings, tokenize, stem, formatTags, GENERIC, search } from "./catalog.js";
import { resolveColor, colorName } from "./colors.js";
import { normalize } from "../../shared/places.js";
import { isStopLayer } from "./spec.js";
import { faithTags } from "./faiths.js";
import { figurePhrases, figureLevels } from "../plugins/index.js";

const set = (s) => new Set(s.split(" "));

// Words around a figure ("where renters live", "the share of seniors per neighbourhood").
const FIGURE_WORDS = set("by per level levels live lives living share percent percentage proportion rate rates people who most concentration concentrated across with");

// Words that carry no instruction here.
const FILLER = set(
  "a an the all every each some any of in on at for to from with and or but so its it's their there here this that these those me my i i'm i'd we us our you u your can could would will please pls plz just only also too now then actually instead " +
    "want wanted need don dont t like see show showing shows display draw plot map maps put add adding include including highlight mark find get where whats what's what is are be was some dots layer layers one ones um uh ok okay hey well let let's lets do make set turn should be more colour color use go view as",
);
// Messages made of only these (and filler) ask for nothing.
const SOCIAL = set("thanks thank thx ty cool great nice good awesome perfect looks look hello hi hey yes yeah no nope ok okay wow lol love it map this is what");

// The one layer whose name has all of a removal's words but the removing
// itself ("drop the dots layer": "dots"), else null.
const NOT_NAMING = set("a an the please pls get layer layers all of it them from map");
function layerNamedBy(spec, words) {
  const said = words.filter((w) => !REMOVE.has(w) && !NOT_NAMING.has(w)).flatMap((w) => tokenize(w));
  if (!said.length) return null;
  const hits = spec.layers.filter((l) => { const name = new Set(tokenize(l.label || "")); return said.every((w) => name.has(w)); });
  return hits.length === 1 ? hits[0] : null;
}

// In the editor, "hide" takes a layer off the map being defined, like "remove".
const REMOVE = set("remove delete drop hide clear rid off anymore");
const LABELS = set("label labels labelled labeled labelling names name named text font");
const LABELS_OFF = set("hide no without unlabel");
const REPLACE = set("replace swap change switch instead");
const THICKER = set("thicker thick wider bolder bold heavier heavy");
const THINNER = set("thinner narrower lighter thin finer");
// Dashed lines or solid ones ("make the ski lifts dashed").
const DASHED = set("dashed dotted dashes dash");
const SOLID = set("solid undashed");
// Areas filled or not ("no fill", "outlines only").
const FILL = set("fill filled fills shading shaded");
const FILL_OFF = set("no without none remove hide off clear delete drop");
const UNFILLED = set("unfilled hollow");
// Areas' outlines on or off ("no border"); "outlines only": no fill.
const BORDER = set("border borders outline outlines outlined edge edges");
// The map's hillshading (js/map/core/relief.js): "hillshading", "shaded relief",
// "show the terrain"; off with FILL_OFF's words ("no hillshading").
const TERRAIN = set("hillshading hillshade hillshaded relief terrain topo topographic topography");
// Bigger or smaller: label text with "labels" ("make the ward labels bigger"), else lines and dots.
const BIGGER = set("bigger larger big large huge");
const SMALLER = set("smaller small tiny tinier");
const MORE = set("also too include add plus another");
const PRONOUNS = set("them it they those these");
const ALL = set("everything all layers");
const ORDINALS = { first: 0, second: 1, third: 2, fourth: 3 };
const SAME = set("same match matching");
// "by frequency": shade routes by how often they run (with "shade", "colour").
const SHADE = set("shade shaded shading coloured colored colour color");
// Words between "stops on" and "routes": "stops on the frequent bus routes".
const ROUTE_WORDS = set("the these those shown visible displayed drawn my our current mapped selected frequent bus transit tram streetcar");

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// A misspelt concept name ("parsk", "libary", "grocry stores"): one edit for
// short words, two for long ones, against concept names only.
function fuzzyThing(catalog, phrase) {
  const norm = tokenize(phrase).join(" ");
  if (norm.length < 4) return null;
  const limit = norm.length >= 8 ? 2 : 1;
  let best = null;
  for (const c of catalog.concepts) {
    // Misspellings keep their first letter: "bigger" isn't "rigger".
    if (c._nameNorm[0] !== norm[0]) continue;
    const d = editDistance(norm, c._nameNorm);
    if (d <= limit && (!best || d < best.d || (d === best.d && c.prio && !best.c.prio))) best = { c, d };
  }
  return best?.c || null;
}

// The catalog entry a single word names ("hospitals", "creeks"), if one
// clearly does: a curated entry with it as a term, else an entry with it in
// its name (see below), else the one entry with it as a term.
function termThing(catalog, word) {
  const w = stem(word.toLowerCase());
  if (w.length < 3) return null;
  const { results } = search(catalog, word, "", 12);
  const term = results.map((r) => r.c).filter((c) => c._termNorms.has(w) || c._name.includes(w));
  // Not buildings or vending machines: "pizza" means places to eat it.
  const named = term.filter((c) => c._name.includes(w) && !("building" in c.tags) && c.tags.amenity !== "vending_machine");
  for (const tier of [term.filter((c) => c.prio), named, term]) {
    const kinds = [...new Map(tier.map((c) => [JSON.stringify(c.tags), c])).values()];
    if (kinds.length === 1) return kinds[0];
    if (kinds.length > 1) return mergeKinds(kinds);
  }
  return null;
}

// A thing found by one of its search words is only sure when the word is
// what OSM calls it ("hospitals": amenity=hospital, "pizza": cuisine=pizza)
// or the concept is one of ours (tools/curated.json). Else it's weak: a preset's
// search aid ("pop" for drink vending machines, "arrows" for hunting shops) or
// a word of a longer name ("visible", of Visible Railway Track Remnants).
function weakTerm(c, word) {
  if (c.id?.startsWith("x/")) return false;
  const w = stem(word.toLowerCase());
  const said = Object.values(c.tags).flat().flatMap((v) => tokenize(String(v).replace(/_/g, " ")).map(stem));
  return !said.includes(w);
}

// Entries that differ in one tag's value only (Sushi Restaurant, Sushi Fast
// Food: amenity=restaurant|fast_food cuisine=sushi) are one thing, both
// kinds shown. Anything else is ambiguous: null.
function mergeKinds(kinds) {
  if (kinds.length > 4) return null;
  const keys = Object.keys(kinds[0].tags).sort().join();
  if (!kinds.every((c) => Object.keys(c.tags).sort().join() === keys)) return null;
  const tags = {};
  for (const k of Object.keys(kinds[0].tags)) {
    const vals = [...new Set(kinds.flatMap((c) => [].concat(c.tags[k])))];
    if (vals.includes("*")) return null;
    tags[k] = vals.length === 1 ? vals[0] : vals;
  }
  if (Object.values(tags).filter(Array.isArray).length !== 1) return null;
  return { id: null, name: kinds.map((c) => c.name).join(" / "), tags, merged: true };
}

const sameTags = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const UNDO_FILLER = set("that it this the last change one step please pls oops actually just no nope ok can you go back take");

/** Does the message ask to undo the last change ("undo", "undo that", "go back")? */
export function isUndo(text) {
  const words = String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const asks = words.some((w) => w === "undo" || w === "revert") || /\b(go|take (that|it)) back\b/i.test(text);
  return asks && words.every((w) => w === "undo" || w === "revert" || UNDO_FILLER.has(w));
}

/**
 * @param {object} catalog
 * @param {object} spec  the current map
 * @param {string} text
 * @param {object[]} places  place-index entries spotted in the text (spotPlaces)
 * @returns {{area: string[], actions: object[]} | null}
 */
/** "all of them", "both", "all": every one of the buttons just offered. */
export const isAllOfThem = (text) => /^(?:(?:add|show|remove|delete|pick|choose|take|i'?ll\s+take|yes,?)\s+)?(?:all(?:\s+of)?(?:\s+(?:them|those|these|the\s+above))?|both(?:\s+of\s+them)?|every(?:\s+one|thing)(?:\s+of\s+them)?|the\s+lot)(?:\s+please)?[\s.!]*$/i.test(String(text).trim());

// Starting over: "reset", "start over", "clear the map", "remove everything"
// (layers and pins; the area stays). "remove all layers" keeps the pins.
const CLEAR_ALL = /^(?:please\s+)?(?:(?:reset|clear|wipe)(?:\s+(?:the|this))?(?:\s+(?:map|all|everything))?|start\s+(?:over|again|fresh|from\s+scratch)|(?:a\s+)?(?:new|blank|empty|fresh|clean)\s+(?:map|slate)|(?:remove|delete|clear|drop|get\s+rid\s+of)\s+(?:everything|all(?:\s+the)?(?:\s+things)?))(?:\s+please)?[\s.!]*$/i;
const CLEAR_LAYERS = /^(?:please\s+)?(?:remove|delete|clear|drop|hide|get\s+rid\s+of)\s+(?:all\s+(?:of\s+)?(?:the\s+)?|every\s+)layers?(?:\s+please)?[\s.!]*$/i;

/** Does the message ask to start over ("reset", "start over", "clear the map")? */
export const isStartOver = (text) => CLEAR_ALL.test(String(text).trim());

export function parseRequest(catalog, spec, text, places = []) {
  const said = String(text).trim();
  if (CLEAR_ALL.test(said)) return { area: [], actions: [{ op: "clear", pins: true }] };
  if (CLEAR_LAYERS.test(said)) return { area: [], actions: [{ op: "clear", pins: false }] };
  // Words, and colours as hex codes ("#ffff00", "#ff0").
  const words = String(text).toLowerCase().match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![\p{L}\p{N}])|[\p{L}\p{N}]+/gu) || [];
  if (!words.length) return null;
  const kind = Array(words.length).fill(null); // what each word was read as
  const mark = (i, n, k) => {
    for (let j = i; j < i + n; j++) kind[j] = k;
  };
  const free = (i, n) => [...Array(n).keys()].every((k) => i + k < words.length && !kind[i + k]);

  // Places, as spotted by the app (js/shared/places.js).
  const label = (p) => `${p.name}${p.context ? `, ${p.context}` : ""}`;
  const placeHits = [];
  // The area's own places count as said too ("drop west vancouver"), and
  // longer names go first: "west vancouver" before "vancouver".
  // (By name: how one was first typed, "Saanich, BC", needn't be said again.)
  const current = (spec.places || []).filter((p) => typeof p === "object" && p.name && !places.some((q) => q.osm && q.osm === p.osm)).map(({ said, ...p }) => p);
  const nameLength = (p) => normalize(p.said || p.name).split(" ").length;
  // (A place called just "Downtown", Vancouver's, is the word: "bike lanes in downtown chicago".)
  const justDowntown = (p) => DOWNTOWN.some((w) => w.join(" ") === normalize(p.said || p.name));
  // "uptown waterloo": Waterloo's downtown, as it's called there, when no Uptown
  // in Waterloo was found ("uptown charlotte", said with its city, was), not
  // an Uptown elsewhere (Chicago's, #262).
  const sayings = [...places, ...current].map((p) => normalize(p.said || p.name).split(" "));
  const before = (i) => sayings.some((name) => name.every((w, k) => normalize(words[i + k] || "") === w));
  const uptowns = new Set(words.flatMap((w, i) => (w === "uptown" && before(i + 1) ? [i] : [])));
  const strayUptown = (p) => uptowns.size && normalize(p.said || p.name) === "uptown";
  for (const p of [...places, ...current].filter((p) => !justDowntown(p) && !strayUptown(p)).sort((a, b) => nameLength(b) - nameLength(a))) {
    const name = normalize(p.said || p.name).split(" ");
    for (let i = 0; i + name.length <= words.length; i++) {
      if (free(i, name.length) && name.every((w, k) => normalize(words[i + k]) === w)) {
        mark(i, name.length, { place: p });
        placeHits.push(p);
        break;
      }
    }
  }

  // "downtown", "downtown calgary", "the city centre": the area's (or the
  // place's) downtown (js/map/core/downtown.js), not a name to look for. (A
  // place with the word in its name, "Downtown Eastside", was spotted above.)
  let downtown = false;
  for (const phrase of DOWNTOWN) {
    for (let i = 0; i + phrase.length <= words.length; i++) {
      if (!free(i, phrase.length) || !phrase.every((w, k) => words[i + k] === w)) continue;
      mark(i, phrase.length, { downtown: true });
      downtown = true;
    }
  }
  for (const i of uptowns) if (free(i, 1)) { mark(i, 1, { downtown: true }); downtown = true; }

  // "by frequency", "by how often they run"; "bus frequencies" (not "high
  // frequency buses", which are the frequent ones).
  let byFreq = false;
  for (let i = 0; i < words.length; i++) {
    const after = (j) => j >= words.length || ["in", "for", "of", "on", "around", "across"].includes(words[j]);
    const n = words[i] === "by" ? (/^frequenc/.test(words[i + 1] || "") ? 2 : words[i + 1] === "how" && words[i + 2] === "often" ? 3 : 0) : /^frequenc(y|ies)$/.test(words[i]) && i > 0 && words[i - 1] !== "high" && after(i + 1) ? 1 : 0;
    if (!n || !free(i, n)) continue;
    let k = i + n;
    while (["they", "it", "run", "runs", "come", "comes", "of", "service"].includes(words[k]) && !kind[k]) k++;
    mark(i, k - i, { freq: true });
    byFreq = true;
  }
  if (byFreq) words.forEach((w, i) => !kind[i] && SHADE.has(w) && mark(i, 1, { freq: true }));

  // "stops on these routes", "bus stops for the frequent routes", "stops
  // served by the routes": only the stops of the routes on the map.
  let onRoutes = false;
  for (let i = 0; i < words.length; i++) {
    const by = ["served", "used"].includes(words[i]) && words[i + 1] === "by" ? 2 : ["on", "for", "along", "serving", "of"].includes(words[i]) ? 1 : 0;
    if (!by || !words.slice(0, i).some((w) => /^(stops?|platforms?|stations?)$/.test(w))) continue; // not "names on the bus routes"
    let k = i + by;
    while (k - i - by < 3 && ROUTE_WORDS.has(words[k])) k++;
    if (!["routes", "lines"].includes(words[k]) || /^\d/.test(words[k + 1] || "") || !free(i, k + 1 - i)) continue;
    if (["shown", "drawn", "displayed", "visible"].includes(words[k + 1])) k++; // "the routes shown"
    mark(i, k + 1 - i, { onRoutes: true });
    onRoutes = true;
  }

  // Figures from a source plugin's data ("renters", "median income by census
  // tract"; js/map/plugins/: figures, figureLevels), longest first. A thing the
  // catalog knows by as many words or more wins ("detached houses", not
  // "detached"; "shelter costs", not "shelter").
  const spotted = spotThings(catalog, words.join(" "));
  const saysAt = (want, i) => want.every((w, k) => words[i + k] === w || (k === want.length - 1 && words[i + k] === `${w}s`));
  const figures = [];
  let level = null;
  for (const f of figurePhrases()) {
    const want = f.words.split(" ");
    for (let i = 0; i + want.length <= words.length; i++) {
      if (!free(i, want.length) || !saysAt(want, i)) continue;
      if (spotted.some((h) => h.n >= want.length && h.i < i + want.length && h.i + h.n > i)) continue;
      mark(i, want.length, { figure: f });
      figures.push({ i, ...f });
    }
  }
  // A level only with a figure, or right after "by", "per", "each"
  // ("show the neighbourhoods" is the OSM ones; "now by neighbourhood" isn't).
  for (const l of figureLevels()) {
    const want = l.words.split(" ");
    for (let i = 0; i + want.length <= words.length; i++) {
      if (!free(i, want.length) || !saysAt(want, i) || !(figures.length || ["by", "per", "each"].includes(words[i - 1]))) continue;
      mark(i, want.length, { level: l });
      level ||= l;
    }
  }
  if (figures.length || level) words.forEach((w, i) => !kind[i] && (FIGURE_WORDS.has(w) || SHADE.has(w)) && mark(i, 1, { figure: true }));
  // One figure at a time: a map is coloured by one.
  if (new Set(figures.map((f) => f.key)).size > 1) return null;
  if (level && figures.length && level.plugin !== figures[0].plugin) return null;

  // Things: exact names and terms, then a layer's own label ("the boundaries"
  // for "municipal boundaries"), then misspellings.
  const things = [];
  // A name-found layer's whole label of two or more words first ("home
  // depot", "burger king"), so its words aren't read as other things ("depot").
  for (const l of spec.layers) {
    if (l.conceptId !== null) continue;
    const want = tokenize(l.label);
    if (want.length < 2) continue;
    for (let i = 0; i < words.length; i++) {
      let j = i, k = 0;
      while (j < words.length && k < want.length) {
        const t = tokenize(words[j]);
        if (!t.length && j > i) { j++; continue; }
        if (t.length !== 1 || t[0] !== want[k]) break;
        j++; k++;
      }
      if (k === want.length && free(i, j - i)) {
        mark(i, j - i, { layer: l });
        things.push({ i, layer: l });
      }
    }
  }
  for (const h of spotThings(catalog, words.join(" "))) {
    if (!free(h.i, h.n)) continue;
    mark(h.i, h.n, { thing: h.concept, words: h.words });
    things.push({ i: h.i, concept: h.concept, words: h.words });
  }
  const layerWords = spec.layers.map((l) => ({ l, toks: new Set(tokenize(l.label)) }));
  for (let i = 0; i < words.length; i++) {
    if (kind[i] || FILLER.has(words[i])) continue;
    const t = tokenize(words[i]);
    const hit = t.length && layerWords.find((x) => t.every((w) => x.toks.has(w)));
    if (hit) {
      mark(i, 1, { layer: hit.l });
      things.push({ i, layer: hit.l });
    }
  }

  // A faith before a thing narrows it: "catholic churches", "sunni mosques",
  // "catholic schools" (js/map/core/faiths.js); "roman catholic", "greek orthodox".
  for (const t of things) {
    if (!t.concept) continue;
    for (const n of [3, 2, 1]) {
      const i = t.i - n;
      if (i < 0 || !free(i, n)) continue;
      const faith = faithTags(words.slice(i, t.i).join(" "), t.concept.tags);
      if (!faith) continue;
      t.words = `${words.slice(i, t.i).join(" ")} ${t.words}`;
      t.i = i;
      t.faith = faith;
      mark(i, n, { thing: t.concept, words: t.words });
      break;
    }
  }
  // A faith alone ("catholic", "show me the sikh ones"): its places of worship.
  // Not one before a thing it doesn't fit ("sunni churches": not understood).
  const worship = catalog.byId?.get("x/worship");
  for (let i = 0; worship && i < words.length; i++) {
    for (const n of [3, 2, 1]) {
      if (!free(i, n) || kind[i + n]?.thing) continue;
      const faith = faithTags(words.slice(i, i + n).join(" "), worship.tags);
      if (!faith) continue;
      const w = words.slice(i, i + n).join(" ");
      mark(i, n, { thing: worship, words: w });
      things.push({ i, concept: worship, words: w, faith });
      break;
    }
  }

  // A number after a thing picks one by its ref: "bus route 7", "route number 201".
  for (const t of things) {
    if (!t.concept) continue;
    let j = t.i + t.words.split(" ").length;
    if (words[j] === "number" || words[j] === "no") j++;
    if (/^\d+[a-z]?$/.test(words[j] || "") && !kind[j]) {
      mark(t.i, j - t.i + 1, { thing: t.concept, words: t.words });
      t.ref = words[j];
    }
  }

  // Colours ("dark green", "red"), possibly naming a layer ("the red layer").
  const colors = [];
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if (!free(i, n)) continue;
      const c = resolveColor(words.slice(i, i + n).join(" "));
      if (!c) continue;
      mark(i, n, { color: c });
      const names = ["layer", "one"].includes(words[i + n]);
      colors.push({ i, color: c, word: words.slice(i, i + n).join(" "), names });
    }
  }

  const spelt = (w) => tokenize(w).every((t) => catalog.words?.has(t));
  for (let i = 0; i < words.length; i++) {
    if (kind[i] || GENERIC.has(stem(words[i])) || spelt(words[i])) continue;
    const t = fuzzyThing(catalog, words[i] + (words[i + 1] && !kind[i + 1] && !FILLER.has(words[i + 1]) ? ` ${words[i + 1]}` : ""));
    const t1 = t ? null : fuzzyThing(catalog, words[i]);
    const c = t || t1;
    if (!c || FILLER.has(words[i]) || [REMOVE, LABELS, REPLACE, THICKER, THINNER, DASHED, SOLID, FILL, UNFILLED, BORDER, TERRAIN, BIGGER, SMALLER, SOCIAL].some((s) => s.has(words[i]))) continue;
    const n = t ? 2 : 1;
    mark(i, n, { thing: c, words: words.slice(i, i + n).join(" ") });
    things.push({ i, concept: c, words: words.slice(i, i + n).join(" ") });
  }

  // A word that's one of a catalog entry's search terms ("hospitals",
  // "creeks"), when one entry clearly fits best.
  for (let i = 0; i < words.length; i++) {
    if (kind[i] || words[i] in ORDINALS || GENERIC.has(stem(words[i])) || [FILLER, SOCIAL, REMOVE, LABELS, LABELS_OFF, REPLACE, THICKER, THINNER, DASHED, SOLID, FILL, UNFILLED, BORDER, TERRAIN, BIGGER, SMALLER, MORE, PRONOUNS, ALL, SAME].some((s) => s.has(words[i]))) continue;
    const c = termThing(catalog, words[i]);
    if (!c) continue;
    mark(i, 1, { thing: c, words: words[i] });
    things.push({ i, concept: c, words: words[i], weak: weakTerm(c, words[i]) });
  }

  // Words written side by side in the message, no "and" or comma between.
  const writtenTogether = (ws) => new RegExp(`(^|[^\\p{L}])${ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}`, "iu").test(text);
  // Every other word must be one we know, except for one run of unknown
  // words in a plain "show X" request, which may be a name ("the ixpress",
  // "victoria park"): the app then looks it up among the area's features.
  const has = (s) => words.some((w, i) => !kind[i] && s.has(w));
  const unknown = [];
  for (const [i, w] of words.entries()) {
    if (kind[i]) continue;
    const known = GENERIC.has(stem(words[i])) || [FILLER, SOCIAL, REMOVE, LABELS, LABELS_OFF, REPLACE, THICKER, THINNER, DASHED, SOLID, FILL, UNFILLED, BORDER, TERRAIN, BIGGER, SMALLER, MORE, PRONOUNS, ALL, SAME].some((s) => s.has(w)) || w in ORDINALS;
    if (!known) unknown.push(i);
  }
  if (unknown.length) {
    // With the things said right after it, as one name ("victoria park", "iron
    // horse trail", "fairview park mall"), when those are all the things said.
    const from = unknown[0];
    let to = unknown.at(-1);
    while (kind[to + 1]?.thing) to++;
    const run = unknown.at(-1) - from + 1 === unknown.length;
    const named = things.every((t) => t.i > unknown.at(-1) && t.i <= to) && (to === unknown.at(-1) || writtenTogether(words.slice(from, to + 1)));
    const plain = named && !colors.some((c) => c.names) && ![REMOVE, LABELS, REPLACE, THICKER, THINNER, DASHED, SOLID, FILL, UNFILLED, BORDER, TERRAIN, BIGGER, SMALLER, SAME].some(has);
    if (!run || !plain) return null;
    const name = words.slice(from, to + 1).join(" ");
    // (The things in it, as the kinds of feature it likely is: "park", leisure=park.)
    const like = things.map((t) => t.concept.tags);
    return { area: placeHits.map(label), actions: [], lookup: { name, color: colors[0]?.word || "", ...(like.length ? { like } : {}) }, ...(downtown ? { downtown } : {}) };
  }

  const paint = colors.filter((c) => !c.names);
  // "shaded relief", "terrain shading": the hillshading's, not a fill.
  const fillSaid = has(FILL) && !(has(TERRAIN) && !words.some((w) => ["fill", "filled", "fills"].includes(w)));
  const removing = has(REMOVE) && !has(LABELS) && !fillSaid && !has(BORDER) && !has(TERRAIN);
  const terrain = has(TERRAIN) ? !has(FILL_OFF) : null;
  const labelsOn = has(LABELS) ? !has(LABELS_OFF) : null;
  const size = has(BIGGER) ? "bigger" : has(SMALLER) ? "smaller" : null;
  // Label text when the message says labels, or says nothing but "bigger"
  // right after a label resize ("make the labels bigger", "bigger").
  const labelSize = size && (labelsOn === true || (labelsOn === null && !things.length && spec.lastSize === "labelSize")) ? size : null;
  const width = has(THICKER) || (size === "bigger" && !labelSize) ? "thicker" : has(THINNER) || (size === "smaller" && !labelSize) ? "thinner" : null;
  const dash = has(DASHED) ? true : has(SOLID) ? false : null;
  const only = words.includes("only") || words.includes("just");
  // "just the labels": the labels and nothing else of the areas.
  const labelsOnly = has(LABELS) && only && !has(LABELS_OFF);
  const outlinesOnly = has(BORDER) && only && !has(FILL_OFF);
  const fill = labelsOnly || outlinesOnly ? false : fillSaid ? !has(FILL_OFF) : has(UNFILLED) ? false : null;
  const border = labelsOnly ? false : has(BORDER) ? !has(FILL_OFF) : null;
  const sameIdx = words.findIndex((w, i) => !kind[i] && SAME.has(w));

  // Which things are on the map already, which are new. When the message acts
  // on layers already there (remove or "hide", restyle), a thing the catalog
  // lists as an alternative to a layer's concept counts as that layer
  // ("hide the graveyards" for a cemeteries layer).
  const onLayers = removing || paint.length > 0 || width || dash !== null || fill !== null || border !== null || labelsOn !== null || sameIdx >= 0 || byFreq || onRoutes;
  things.sort((a, b) => a.i - b.i);
  const refs = [];
  const news = [];
  // "all swimming pools": every one, not only the public ones (a concept's
  // `all`), in place of a layer of the public ones; "all bus stops": not
  // only the routes' stops.
  for (const t of things) {
    const j = words[t.i - 1] === "the" ? t.i - 2 : t.i - 1;
    if (!["all", "every"].includes(words[j])) continue;
    t.all = true;
    const every = t.concept?.all && catalog.byId.get(t.concept.all);
    if (!every) continue;
    t.replaces = spec.layers.find((x) => x.conceptId === t.concept.id);
    t.concept = every;
    t.chosen = true;
  }
  // A thing's tags: its concept's, and what narrows it (a faith, a route's ref).
  const thingTags = (t) => ({ ...t.concept.tags, ...(t.faith || {}), ...(t.ref ? { ref: t.ref } : {}) });
  for (const t of things) {
    const tags = t.concept ? thingTags(t) : undefined;
    t.l = t.layer || spec.layers.find((x) => sameTags(x.tags, tags));
    // (Not between two curated concepts, which are distinct on purpose: wards aren't municipal boundaries.)
    const alt = (x) => x.candidates?.includes(t.concept.id) && !(t.concept.prio && catalog.byId.get(x.conceptId)?.prio);
    // Or the layer of every one of them ("remove pools" for a layer of all
    // swimming pools), or one whose name has these words.
    const named = (x) => { const want = tokenize(t.words || ""); const have = new Set(tokenize(x.label)); return want.length > 0 && want.every((w) => have.has(w)); };
    if (!t.l && onLayers && !t.ref && !t.faith) t.l = spec.layers.find((x) => x.conceptId === t.concept.id || alt(x)) || spec.layers.find((x) => (t.concept.all && x.conceptId === t.concept.all) || named(x));
    if (t.l) refs.includes(t.l) || refs.push(t.l);
    else if (!news.some((n) => sameTags(thingTags(n), tags))) news.push(t);
  }
  for (const c of colors.filter((c) => c.names)) {
    const l = spec.layers.find((x) => x.style.color.toLowerCase() === c.color || colorName(x.style.color) === c.word);
    if (!l) return null;
    refs.push(l);
  }
  for (const [w, n] of Object.entries(ORDINALS)) if (has(new Set([w])) && spec.layers[n]) refs.push(spec.layers[n]);
  const pronoun = has(PRONOUNS);
  const everything = has(ALL) && !things.length;
  const replacing = has(REPLACE) && news.length > 0;
  const ownColour = pairColours(text, words, kind, things, paint);
  // Where the layers named are mentioned (for "same colour as the parks").
  const mentions = things.filter((t) => t.l).map((t) => ({ i: t.i, l: t.l }));

  const actions = [];
  const id = (l) => l.id;
  // The layer from that figure's plugin already on the map, if any.
  const figPlugin = figures[0]?.plugin || level?.plugin;
  const figLayer = figPlugin && spec.layers.find((l) => l.source?.plugin === figPlugin);
  if (removing && (figures.length || level) && !figLayer) return null;
  // Style targets: the layers named, else "them"/"it" (the layers the last
  // message changed, else the newest), else everything, else, with nothing
  // named ("actually purple"), the layers the last message changed or the only layer.
  const recent = (spec.recent || []).map((id) => spec.layers.find((l) => l.id === id)).filter(Boolean);
  let targets = refs;
  if (!targets.length && pronoun && spec.layers.length) targets = recent.length ? recent : [spec.layers.at(-1)];
  if (!targets.length && everything) targets = spec.layers;
  if (!targets.length && !news.length) targets = recent.length ? recent : spec.layers.length === 1 ? spec.layers : [];

  if (sameIdx >= 0 && refs.length && !paint.length && !news.length) {
    // "same colour as the parks", "make the cemeteries match the parks": the
    // colour of the layer named after "same"/"match", for the other layer
    // named, else the layers the last message changed.
    const source = (mentions.find((m) => m.i > sameIdx) || mentions.at(-1)).l;
    const others = refs.filter((l) => l !== source);
    const to = others.length ? others : recent.filter((l) => l !== source);
    if (!to.length) return null;
    for (const l of to) actions.push({ op: "color", layer: id(l), color: source.style.color });
  } else if (replacing) {
    // "replace X with Y", "instead of X show Y", "Y instead" (with one layer).
    const old = refs[0] || (spec.layers.length === 1 ? spec.layers[0] : null);
    if (!old || news.length !== 1) return null;
    const y = news[0];
    actions.push({ op: "replace", layer: id(old), what: y.words, osm: formatTags(thingTags(y), Infinity) });
  } else if (removing) {
    if (figLayer && !refs.length) actions.push({ op: "remove", layer: id(figLayer) });
    else if (!refs.length && !pronoun) {
      // "drop west vancouver": a place of the area, not a layer (below).
      const inArea = (spec.places || []).some((p) => typeof p === "object" && placeHits.some((h) => h.osm === p.osm));
      // "drop dots": words no layer was found by, filler ones too ("dots"),
      // all in one layer's name ("how people get to work (dots)"), and only one's.
      const named = !inArea && !things.length && layerNamedBy(spec, words);
      if (named) actions.push({ op: "remove", layer: id(named) });
      else if (!inArea || things.length) return null;
    } else for (const l of targets) actions.push({ op: "remove", layer: id(l) });
  } else {
    // A weak word next to a layer on the map is likelier about that layer
    // ("make the ski lifts pop", "ski lifts with arrows") than a new thing:
    // not understood, so the app offers the layer's settings.
    if (refs.length && news.some((t) => t.weak)) return null;
    // Fill, border and width with new things go to the thing they're said
    // next to ("parks with no fill", "thick red bus routes", "add schools
    // with no fill and make the parks thicker"): a new one takes them when
    // added, one on the map as a change.
    const cue = (...sets) => words.findIndex((w, i) => !kind[i] && sets.some((x) => x.has(w)));
    const nearest = (at) => {
      if (at < 0 || !things.length) return null;
      const gap = (t) => { const end = t.i + (t.words ? t.words.split(" ").length : 1) - 1; return at < t.i ? t.i - at : Math.max(0, at - end); };
      const t = things.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      return t.l || t;
    };
    const newStyle = new Map(news.map((t) => [t, {}])); // new thing -> its style
    const restyle = []; // [layer, action] for layers on the map
    const give = (value, at, put, op) => {
      if (value === null || !news.length) return;
      const o = nearest(at);
      if (o && !newStyle.has(o) && o.id) restyle.push(op(o));
      else for (const t of newStyle.has(o) ? [o] : news) put(newStyle.get(t));
    };
    give(fill, labelsOnly ? cue(LABELS) : outlinesOnly ? cue(BORDER) : cue(FILL, UNFILLED), (x) => (x.fill = fill), (l) => ({ op: "fill", layer: id(l), on: fill }));
    give(border, labelsOnly ? cue(LABELS) : cue(BORDER), (x) => (x.outline = border), (l) => ({ op: "outline", layer: id(l), on: border }));
    give(width, cue(THICKER, THINNER, BIGGER, SMALLER), (x) => (x.width = width), (l) => ({ op: "width", layer: id(l), width }));
    for (const t of news) {
      const osm = formatTags(thingTags(t), Infinity);
      if (t.replaces && !has(MORE)) {
        actions.push({ op: "replace", layer: id(t.replaces), what: t.words, osm, concept: t.concept.id });
        continue;
      }
      actions.push({ op: "add", what: t.ref ? `${t.words} ${t.ref}` : t.words, osm, color: ownColour(t)?.word || "", labels: labelsOn === true, ...(dash ? { dash: true } : {}), ...newStyle.get(t), ...(byFreq ? { byFrequency: true } : {}), ...(t.all ? { onRoutes: false } : onRoutes ? { onRoutes: true } : {}), ...(t.chosen ? { concept: t.concept.id } : {}), ...(t.concept.merged ? { exact: t.concept.name } : {}) });
    }
    const styling = news.length ? [] : targets;
    if ((paint.length || width || dash !== null || fill !== null || border !== null || labelsOn !== null || byFreq || onRoutes) && !news.length && !styling.length) return null;
    const colourFor = (l) => things.filter((t) => t.l === l).map(ownColour).find(Boolean) || (things.length ? null : paint[0]);
    // With new things, a layer on the map named with a colour of its own
    // still takes it ("make the parks green and add benches").
    if (news.length) for (const l of refs) {
      const c = colourFor(l);
      if (c) actions.push({ op: "color", layer: id(l), color: c.word });
    }
    actions.push(...restyle);
    for (const l of styling) {
      const c = colourFor(l);
      if (c) actions.push({ op: "color", layer: id(l), color: c.word });
      if (width) actions.push({ op: "width", layer: id(l), width });
      if (dash !== null) actions.push({ op: "dash", layer: id(l), on: dash });
      if (fill !== null) actions.push({ op: "fill", layer: id(l), on: fill });
      if (border !== null) actions.push({ op: "outline", layer: id(l), on: border });
      if (labelsOn !== null) actions.push({ op: "labels", layer: id(l), on: labelsOn });
      if (labelSize) actions.push({ op: "labelSize", layer: id(l), size: labelSize });
      if (byFreq) actions.push({ op: "frequency", layer: id(l), on: true });
      if (onRoutes) actions.push({ op: "onRoutes", layer: id(l), on: true });
      else if (isStopLayer(l) && l.style.onRoutes && things.some((t) => t.all && t.l === l)) actions.push({ op: "onRoutes", layer: id(l), on: false });
      // Naming a layer switched off in the panel ("show the parks") shows it again.
      if (!l.style.visible && refs.includes(l)) actions.push({ op: "visible", layer: id(l), on: true });
    }
    if (terrain !== null) actions.push({ op: "hillshade", on: terrain });
    // A figure: colour the plugin's layer by it, else add one coloured by it;
    // a level alone ("by census tract") shows that layer at that level.
    const f = figures[0];
    const asked = level ? { source: level.source } : {};
    // (Without a level, where the figure is best shown, if it says: density as a heatmap.)
    const prefer = !level && f?.source ? { prefer: f.source } : {};
    if (f && figLayer) actions.push({ op: "colorBy", layer: id(figLayer), field: f.key, what: f.words, ...asked, ...prefer });
    else if (f) actions.push({ op: "add", what: f.words, source: { plugin: f.plugin, ...(level?.source || f.source || {}) }, colorBy: f.key });
    else if (level && figLayer) actions.push({ op: "colorBy", layer: id(figLayer), ...asked });
    else if (level) return null;
  }

  // The area: places named replace the current ones, or join them with
  // "also", "too", "add"; "drop west vancouver" takes one of them out (if
  // another stays).
  let area = [];
  if (placeHits.length) {
    const current = (spec.places || []).filter((p) => typeof p === "object");
    const named = (p) => placeHits.some((h) => h.osm === p.osm);
    const left = current.filter((p) => !named(p));
    if (has(REMOVE) && !things.length && current.some(named)) {
      if (left.length) area = left.map(label);
    } else {
      const keep = has(MORE) && !things.length ? left : [];
      area = [...keep, ...placeHits].map(label);
    }
  }
  // Named a layer or a thing but asked nothing we understood about it (a
  // place is something: "parks in Saanich" with parks already showing).
  if (!actions.length && things.length && !area.length) return null;
  if (!actions.length && !area.length && words.some((w, i) => !kind[i] && !FILLER.has(w) && !SOCIAL.has(w))) return null;
  // "show burger king", "home depot": things side by side, with no "and"
  // or comma between, may be a name (a brand, a place): the app looks for
  // it first (`alsoName`), and uses the things if nothing has that name. A
  // place right after a thing counts too ("burger" + King, Ontario); if the
  // name is found, that place isn't the area (`area` in alsoName: without it).
  // `kind`: the words are together one thing the catalog knows ("bus routes"), so they
  // name a chain at most ("beer store": The Beer Store), #1023.
  const adds = actions.filter((a) => a.op === "add");
  const first = kind.findIndex((k) => k?.thing);
  let last = kind.findLastIndex((k) => k?.thing);
  while (kind[last + 1]?.place) last++;
  const span = first >= 0 && adds.length === actions.length && words.slice(first, last + 1);
  const together = span && span.length > 1 && writtenTogether(span);
  if (together && span.every((w, j) => kind[first + j]?.thing || kind[first + j]?.place)) {
    const inSpan = new Set(span.map((w, j) => kind[first + j]?.place).filter(Boolean));
    const rest = area.filter((a) => ![...inSpan].some((p) => label(p) === a));
    return { area, actions, alsoName: { name: span.join(" "), color: adds.find((a) => a.color)?.color || "", area: rest, ...(span.every((w, j) => kind[first + j] === kind[first]) && { kind: true }) }, ...(downtown ? { downtown } : {}) };
  }
  return { area, actions, ...(downtown ? { downtown } : {}) };
}

// A city's downtown, in words (longest first).
const DOWNTOWN = [["central", "business", "district"], ["city", "centre"], ["city", "center"], ["centre", "ville"], ["downtown"], ["cbd"], ["innenstadt"], ["stadtzentrum"]];

// Words that join a list of things said together ("parks and schools").
const LIST_WORDS = new Set(["and", "or", "the", "plus", "also", "a"]);

/**
 * Which colour goes with which thing named: each colour with the thing it's
 * said with, in its part of the message (parts split at commas): the
 * last one not yet coloured since the colour before ("buses in purple",
 * "parks blue and schools red"), else the next one ("purple buses and green
 * trains", "make the parks green and add red benches"). A list said
 * together ("buses and trains in purple") takes its colour together. With
 * one thing, or none, every colour is the first colour (as "show schools in
 * red").
 * @returns {(t) => object | undefined}  a thing's colour
 */
function pairColours(text, words, kind, things, paint) {
  if (things.length <= 1) return () => paint[0];
  const lower = String(text).toLowerCase();
  const part = [...lower.matchAll(/#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![\p{L}\p{N}])|[\p{L}\p{N}]+/gu)].map((m) => (lower.slice(0, m.index).match(/[,;]/g) || []).length);
  const end = (t) => {
    let j = t.i;
    while (j + 1 < words.length && kind[j + 1] === kind[t.i]) j++;
    return j;
  };
  const own = new Map();
  let last = -1;
  for (const [n, c] of paint.entries()) {
    const free = (t) => part[t.i] === part[c.i] && !own.has(t);
    const next = paint[n + 1]?.i ?? Infinity;
    const t = things.filter((t) => free(t) && t.i > last && t.i < c.i).at(-1) || things.find((t) => free(t) && t.i > c.i && t.i < next);
    if (t) own.set(t, c);
    last = c.i;
  }
  // A list: things with only "and", "or", "the"… between them.
  const listed = (a, b) => words.slice(end(a) + 1, b.i).every((w) => LIST_WORDS.has(w));
  for (let k = things.length - 2; k >= 0; k--) {
    const [a, b] = [things[k], things[k + 1]];
    if (!own.has(a) && own.has(b) && listed(a, b)) own.set(a, own.get(b));
  }
  for (let k = 1; k < things.length; k++) {
    const [a, b] = [things[k - 1], things[k]];
    if (!own.has(b) && own.has(a) && listed(a, b)) own.set(b, own.get(a));
  }
  return (t) => own.get(t);
}
