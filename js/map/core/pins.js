// Pins: places you're weighing up (houses to see, hotels), dropped on the
// map by address ("35 Dekay St") or from the right-click popup, each with a
// label and a note. Saved with the map (spec.pins: [{lng, lat, label, note}]).
// Addresses are found in the OSM data itself (addr:housenumber and
// addr:street), so they never leave the browser.

import { NAME_KEYS, norm, houseNumbers } from "../../shared/filters.js";

export const PIN_COLOR = "#111827"; // Tailwind gray-900: unlike any layer colour

// "pin 35 Dekay St", "add 1234 Fort Street, Victoria", "35 dekay".
// With a pin verb it is an address for sure; otherwise only if nothing else
// reads the message (see js/map/core/interpret.js).
const PIN_VERB = String.raw`pin|mark|(?:drop|put|add|place)\s+an?\s+pin\s+(?:at|on|for)`;
const ADDRESS = new RegExp(String.raw`^(?:(${PIN_VERB})|add|show|find|where\s+is)?\s*(\d+[a-z]?)\s+([^\d,][^,]*?)\s*(?:,\s*(.+?))?\s*[.?!]?$`, "i");

/**
 * The address a message asks for, or null.
 * @returns {{number: string, street: string, place: string|null, explicit: boolean}|null}
 */
export function parseAddress(text) {
  const m = ADDRESS.exec(String(text).trim());
  if (!m || !/\p{L}{2}/u.test(m[3])) return null;
  return { number: m[2].toLowerCase(), street: m[3].replace(/\s+/g, " "), place: m[4] || null, explicit: !!m[1] };
}


const LAST = new RegExp(String.raw`^(?:${PIN_VERB})\s+(?:the\s+)?([^\d,][^,]*?)\s+(\d+\s?[a-z]?)\s*(?:,\s*(.+?))?\s*[.!]?$`, "i");
/** An address with its number last ("pin Friedrichstraße 43", "pin rue de Rivoli 35, Paris"), as
 *  parseAddress says one (`last`: so), or null. It may be a name too ("pin pier 21"): that
 *  first. */
export function numberLast(text) {
  const m = LAST.exec(String(text).trim());
  if (!m || !/\p{L}{2}/u.test(m[1])) return null;
  return { number: m[2].toLowerCase().replace(/\s/g, ""), street: m[1].replace(/\s+/g, " "), place: m[3] || null, explicit: true, last: true };
}

/**
 * The house numbers an address may go by, most likely first: "B 1143"
 * as 1143b then 1143; "1143B" as 1143b then 1143 (OSM may have only one of
 * a building's numbers).
 */
export function numbersOf({ number, unit }) {
  const base = number.replace(/[a-z]$/, "");
  return [...new Set([unit && base === number ? number + unit : null, number, base].filter(Boolean))];
}

/**
 * The house number and street of an address as a list writes it (a
 * spreadsheet's Address column), or null: a unit before it is left out
 * ("#15 675 Superior St", "106 770 Central Spur Rd", "PH1 103 Gorge Rd E",
 * "B 2235 Shelbourne", "4-1105 Esquimalt Rd"), as is what follows a comma
 * (", Victoria BC") and a second number ("515/517 Wilson St" → 515).
 */
export function listingAddress(text) {
  const parts = String(text ?? "").replace(/\s+/g, " ").split(",").map((x) => x.trim());
  for (const part of parts) {
    const s = part.replace(/^(?:(?:#|unit|suite|apt\.?|apartment|ph|th)\s*[\w-]*\s+|[a-z]\s+(?=\d)|\w*\d\w*\s*[-–]\s*(?=\d)|\d+[a-z]?\s+(?=\d+[a-z]?\s)(?!\d+(?:st|nd|rd|th)\b))/i, "");
    // (A street may start with a number: "5th Ave".)
    const m = /^(\d+[a-z]?)(?:\s*\/\s*\d+[a-z]?|\s+1\/2)?\s+((?:[^\d]|\d+(?:st|nd|rd|th)\b).*)$/i.exec(s);
    if (!m || !/\p{L}{2}/u.test(m[2])) continue;
    // A unit that is one letter ("B 1143 Greenwood", "Unit B 1143…") may be
    // the house number's own letter elsewhere ("1143B Greenwood").
    const unit = /^(?:(?:#|unit|suite|apt\.?|apartment)\s*)?([a-z])\s*$/i.exec(part.slice(0, part.length - s.length))?.[1];
    return { number: m[1].toLowerCase(), street: m[2], ...(unit ? { unit: unit.toLowerCase() } : {}) };
  }
  return null;
}

// Street names, compared without case, accents, dots or their usual
// abbreviations ("Fort St." = "fort street").
const SHORT = {
  street: "st", avenue: "ave", av: "ave", road: "rd", drive: "dr", boulevard: "blvd", crescent: "cres", court: "ct",
  place: "pl", lane: "ln", terrace: "terr", highway: "hwy", parkway: "pkwy", circle: "cir", square: "sq", trail: "trl",
  saint: "st", north: "n", south: "s", east: "e", west: "w", crt: "ct", heights: "hts",
};
// Numbered streets, spelled out or not ("Fifth Street" = "5th St",
// "Twenty-First Ave" = "21st Ave").
const ORDINAL = Object.fromEntries(("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth " +
  "fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth").split(" ").map((w, i) => [w, i + 1]));
for (const [i, w] of "twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth".split(" ").entries()) ORDINAL[w] = 20 + 10 * i;
ORDINAL.hundredth = 100;
const TENS = Object.fromEntries("twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((w, i) => [w, 20 + 10 * i]));
const nth = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
function ordinals(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (TENS[w] && ORDINAL[words[i + 1]] < 10) out.push(nth(TENS[w] + ORDINAL[words[++i]]));
    else if (ORDINAL[w]) out.push(nth(ORDINAL[w]));
    else out.push(w);
  }
  return out;
}

export const streetKey = (s) => ` ${ordinals(String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/['’`]/g, "")
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean)).map((w) => SHORT[w] || w).join(" ")} `;

// A street key without its type ("central spur rd" → "central spur"), to
// match when only that differs.
const TYPES = new Set(["st", "ave", "rd", "dr", "blvd", "cres", "ct", "pl", "ln", "terr", "hwy", "pkwy", "cir", "sq", "trl", "way", "close", "mews", "row", "walk", "gate", "hts"]);
// (Not the first word: "St Clair", "Terrace Ave".)
const withoutType = (key) => ` ${key.trim().split(" ").filter((w, i) => i === 0 || !TYPES.has(w)).join(" ")} `;

const SHORTS = new Set(Object.values(SHORT));
/** How the names of the streets `street` may be start, plainly: its words up to one that has
 *  another way to be written ("king st n" → "king", "st clair" → "s"), or that a name may
 *  lack ("central spur rd" → "central spur"). Its last may be being typed ("king st e"). */
export function streetStart(street) {
  const words = plain(street).trim().split(" ");
  const i = words.findIndex((w, i) => streetKey(w).trim() !== w || SHORTS.has(w) || (i > 0 && TYPES.has(w)));
  return i < 0 ? words.join(" ") : i ? words.slice(0, i).join(" ") : [...words[0]][0] || "";
}

const middle = (g) => {
  if (g.type === "Point") return g.coordinates;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  return [(w + e) / 2, (s + n) / 2];
};
const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * The start of an address being typed ("pin 35 De"), for suggestions: its
 * house number and as much of the street as there is (maybe ""), or null.
 */
export function addressPrefix(text) {
  const m = new RegExp(String.raw`^\s*(?:(?:${PIN_VERB}|add|show|find|where\s+is)\s+)?(\d+[a-z]?)\s+([^\d,][^,]*)?$`, "i").exec(String(text));
  return m ? { number: m[1].toLowerCase(), street: (m[2] || "").trim() } : null;
}

// Without case, accents or punctuation, but unabbreviated ("dekay stre…").
const plain = (s) => ` ${String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/['’`]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;

/**
 * The places among `features` (those with that house number) on a street
 * called `street`, one per street (and town): [{label, lng, lat}]. An address
 * mapped as both a point and a building counts once, at the point.
 * `prefix`: the street is the start of the name, being typed ("dekay st", "de").
 * With no match, a street whose name differs only by its type matches
 * ("Central Spur Rd" finds OSM's "Central Spur"). `last`: said number last, so labelled so.
 */
export function addressMatches(features, { number, street, prefix = false, last: numberLast = false }) {
  const want = streetKey(street);
  // (A last word typed in full and shortened, "north" as "n", is a whole word: not the
  // start of one, as "n" is of "Newport".)
  const last = plain(street).trim().split(" ").pop();
  const start = [" " + want.trim() + (streetKey(last).trim() !== last ? " " : ""), " " + plain(street).trim()];
  const fits = prefix ? (name) => streetKey(name).startsWith(start[0]) || plain(name).startsWith(start[1]) : (name) => streetKey(name).includes(want);
  const numbered = features.filter((f) => houseNumbers(f.properties?.["addr:housenumber"]).includes(number) && f.properties["addr:street"] && f.geometry);
  const on = (fit) => {
    const byStreet = new Map(); // street -> its features
    for (const f of numbered) if (fit(f.properties["addr:street"])) byStreet.set(f.properties["addr:street"], [...(byStreet.get(f.properties["addr:street"]) || []), f]);
    return byStreet;
  };
  let byStreet = on(fits);
  // None: maybe one side has the street's type and the other doesn't, or
  // another ("Central Spur Rd" where OSM has "Central Spur").
  const core = withoutType(want);
  if (!byStreet.size && !prefix && core.trim()) byStreet = on((name) => withoutType(streetKey(name)) === core);
  // On one street, a town tells places apart; one without a town is the
  // same place as the one with (often a building beside its address point).
  const places = [];
  for (const fs of byStreet.values()) {
    const towns = [...new Set(fs.map((f) => f.properties["addr:city"]).filter(Boolean))];
    for (const town of towns.length > 1 ? towns : [null]) {
      const mine = town ? fs.filter((f) => f.properties["addr:city"] === town) : fs;
      places.push({ f: mine.find((f) => f.geometry.type === "Point") || mine[0], town });
    }
  }
  const showTown = places.some((x) => x.town);
  return places.map(({ f, town }) => {
    const p = f.properties;
    const [lng, lat] = middle(f.geometry);
    // The number asked for, as OSM writes it (one of a list: "404,406,408").
    const n = String(p["addr:housenumber"]).split(/\s*[,;]\s*/).find((x) => x.toLowerCase().replace(/\s+/g, "") === number) || number.toUpperCase();
    return { label: `${numberLast ? `${p["addr:street"]} ${n}` : `${n} ${p["addr:street"]}`}${showTown && town ? `, ${town}` : ""}`, lng: round6(lng), lat: round6(lat) };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

// Which pin a message means: "pin 2", "#2", "the pin at 35 dekay", or a
// pin's label or part of it as whole words ("35 dekay", "hotel grand").
// `explicit`: it says "pin". Null if it names no pin and doesn't say "pin".
function whichPins(words, pins, { numbers = false } = {}) {
  let rest = words.replace(/^(?:the|all(?:\s+the)?)\s+/i, "");
  const n = /^(?:pins?\s*)?#?\s*(\d+(?:\s*(?:,|and|&)\s*#?\d+)*)$/i.exec(rest);
  if (n && (numbers || /^(?:pin|#)/i.test(rest))) {
    const ns = n[1].split(/\D+/).filter(Boolean).map(Number);
    return { indexes: ns.filter((k) => k >= 1 && k <= pins.length).map((k) => k - 1), missing: ns.filter((k) => k < 1 || k > pins.length), explicit: true };
  }
  const explicit = /^pin\s+/i.test(rest) || /\s+pin$/i.test(rest);
  rest = rest.replace(/^pin\s+(?:(?:at|on|for)\s+)?/i, "").replace(/\s+pin$/i, "");
  const want = plain(rest);
  const hits = pins.map((p, i) => [p, i]).filter(([p]) => p.label && (plain(p.label).includes(want) || streetKey(p.label).includes(streetKey(rest)))).map(([, i]) => i);
  if (hits.length > 1) return { indexes: [], missing: [], explicit: true, ambiguous: hits };
  if (!hits.length) return explicit ? { indexes: [], missing: [], explicit, unknown: rest } : null;
  return { indexes: hits, missing: [], explicit };
}

/**
 * The pins a message removes: "remove pin 2", "delete pins 1 and 3",
 * "remove the pins", "unpin 35 dekay", "remove 35 Dekay". Null if it isn't
 * about pins. `explicit`: it says "pin", so it's about pins whatever else
 * its words could mean.
 * @returns {{indexes: number[], missing: number[], explicit: boolean, ambiguous?: number[], unknown?: string}|null}
 */
export function pinRemoval(text, pins = []) {
  const m = /^\s*(?:please\s+)?(remove|delete|drop|clear|take\s+(?:off|away)|get\s+rid\s+of|unpin)\s+(.+?)\s*[.!]?$/i.exec(String(text));
  if (!m) return null;
  if (/^(?:the\s+|all\s+(?:the\s+)?)?pins$/i.test(m[2])) return { indexes: pins.map((_, i) => i), missing: [], explicit: true };
  const unpin = /^unpin$/i.test(m[1]);
  const which = whichPins(m[2], pins, { numbers: unpin });
  return which && unpin ? { ...which, explicit: true } : which;
}

/**
 * A new name for a pin: "rename 96 blucher to Brenden's house", "call pin 2
 * the blue house", "rename pin 2 as …". Null if it isn't about a pin.
 * @returns {{indexes: number[], missing: number[], explicit: boolean, label: string, ambiguous?: number[], unknown?: string}|null}
 */
export function pinRename(text, pins = []) {
  const t = String(text).trim().replace(/[.!]$/, "");
  const m = /^(?:please\s+)?(?:rename|call|name|label)\s+(.+?)\s+(?:to|as)\s+(.+)$/i.exec(t)
    || /^(?:please\s+)?(?:rename|call|name|label)\s+(pin\s*#?\d+|#\d+)\s+(.+)$/i.exec(t);
  if (!m) return null;
  const which = whichPins(m[1], pins);
  if (!which) return null;
  const label = m[2].trim().replace(/^(["“'‘])(.*)["”'’]$/, "$2");
  return { ...which, indexes: which.indexes.slice(0, 1), label };
}

// "pin kaufman lofts": a pin verb, then a name to look up in the area.
const PIN_NAME = new RegExp(String.raw`^(?:${PIN_VERB})\s+(?:the\s+)?(.+?)\s*[.!]?$`, "i");
const PIN_TEXT = new RegExp(String.raw`^(?:${PIN_VERB})\s+(.+?)\s*[.!]?$`, "i");
/** The name in "pin <a name>", or null (an address, or not a pin). */
export function pinNameIn(text) {
  const m = PIN_NAME.exec(String(text).trim());
  return m && !parseAddress(text) ? m[1] : null;
}

/** Two streets said to meet, in a name to pin ("king and university", "king & weber",
 *  "erb at westmount", "king/university"): { a, b } as said, else null. The second not
 *  said yet ("king and"): b is "". */
export function crossingIn(name) {
  const t = String(name).trim();
  const m = /^(.+?)\s+(?:and|&|at)\s+(.+)$/i.exec(t) || /^(.+?)\s*[&/]\s*(.+)$/.exec(t) || /^(.+?)\s+(?:and|&|at)$/i.exec(t) || /^(.+?)\s*[&/]$/.exec(t);
  return m ? { a: m[1].trim(), b: (m[2] || "").trim() } : null;
}

/** Pins for crossings (js/map/core/namesearch.js crossings), the nearest `near` first. */
export function crossingPins(features, near, limit = 8) {
  const d = (c) => (near ? Math.hypot(c.lng - near[0], (c.lat - near[1]) * 1.4) : 0);
  return namedPins(features).sort((a, b) => d(a) - d(b)).slice(0, limit);
}

/** What follows "pin", as typed: "the" kept ("pin the great ca" → "the great ca"), and a number too ("pin 25 york"). */
export function pinTextIn(text) {
  const m = PIN_TEXT.exec(String(text).trim());
  return m ? m[1] : null;
}

/**
 * Pins for the features found by a name: one per place. Features of the same
 * brand (or else name), or the same address and one name in the other, within about 300 m of each other
 * are one place (a building and its grounds; a Walmart, its pharmacy and its
 * garden centre; a museum and its historic site; a neighbourhood and its
 * post office), but not a natural feature (natural, water, waterway) and
 * one that isn't (James Bay, the bay and the neighbourhood). The pin goes on the place's
 * most exact feature, named by the shortest name with an address, else the
 * shortest name; the address helps choose between places.
 * @param {(f: object) => number} [score]  how likely a feature is the place meant: a place
 *   takes its best part's, as `score`, and that part's kind word
 * @returns {{label: string, lng: number, lat: number, offer: string, score?: number}[]}
 */
export function namedPins(features, score = null) {
  // A feature's box, and whether two boxes come within ~300 m of each other.
  const boxOf = (g) => { let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity; const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk)); walk(g.coordinates); return [w, s, e, n]; };
  const M = 0.0027; // ~300 m, in degrees of latitude
  const close = (a, b) => { const k = M / Math.cos((a[1] * Math.PI) / 180); return a[0] - k <= b[2] && b[0] - k <= a[2] && a[1] - M <= b[3] && b[1] - M <= a[3]; };
  const size = ([w, s, e, n]) => (e - w) * (n - s);
  const places = [];
  // Points first, then the smallest areas: a place's pin goes on its most exact feature.
  const fs = features.filter((f) => f.geometry).map((f) => ({ f, box: boxOf(f.geometry) })).sort((a, b) => size(a.box) - size(b.box));
  for (const { f, box } of fs) {
    const p = f.properties || {};
    const key = p.brand || p.name;
    const one = { name: p.name || p.brand, addr: pinLabelFor({ ...p, name: "" }), kind: kindWord(p), score: score ? score(f) : 0 };
    // The same brand or name, or the same address, close by: one place (a
    // neighbourhood and its post office, #110); but a place and a natural
    // feature of its name are two (issue #134: James Bay, the neighbourhood
    // and the bay).
    const sort = p.natural || p.water || p.waterway ? "nature" : "made";
    // (At one address, only names one of which says the other: a campus and its rink are two, #351.)
    const alike = (a, b) => { const [m, n] = [looseName(a), looseName(b)]; return ` ${m} `.includes(` ${n} `) || ` ${n} `.includes(` ${m} `); };
    const same = places.find((x) => x.sort === sort && close(x.box, box) && (x.key === key || (one.addr && x.parts.some((q) => q.addr === one.addr && alike(q.name, one.name)))));
    if (same) {
      same.parts.push(one);
      same.box = [Math.min(same.box[0], box[0]), Math.min(same.box[1], box[1]), Math.max(same.box[2], box[2]), Math.max(same.box[3], box[3])];
    } else places.push({ key, sort, at: middle(f.geometry), box, parts: [one] });
  }
  const out = places.map(({ at, parts }) => {
    const byLength = [...parts].sort((a, b) => a.name.length - b.name.length);
    const named = byLength.find((x) => x.addr && x.name) || byLength[0];
    const addr = named.addr || parts.find((x) => x.addr)?.addr || "";
    const best = parts.reduce((a, b) => (b.score > a.score ? b : a));
    return { label: named.name, lng: round6(at[0]), lat: round6(at[1]), offer: addr ? `${named.name}, ${addr}` : named.name, kind: best.kind || parts.find((x) => x.kind)?.kind || "", ...(score ? { score: best.score } : {}) };
  });
  // Choices that would still read alike say what they are ("(park)").
  const counts = out.reduce((m, x) => m.set(x.offer, (m.get(x.offer) || 0) + 1), new Map());
  return out.map(({ kind, ...x }) => (counts.get(x.offer) > 1 && kind ? { ...x, offer: `${x.offer} (${kind})` } : x))
    .sort((a, b) => a.offer.localeCompare(b.offer));
}

/**
 * The pins for a name asked for ("pin james bay"), from the features found
 * by it (js/map/core/data.js findNamed, which finds the name inside longer ones
 * too): `pin` when the features called just that (by any of their names, or
 * brand) are one place, or among them one place as in a neighbourhood or a
 * town (James Bay is also a bay and its post office), else `choices`, those
 * first. Transit routes are nobody's pin: "pin james bay" isn't the 3 James Bay bus.
 * @returns {{pin: object|null, choices: object[]}}  as namedPins gives them
 */
export function pinsForName(features, name) {
  const want = norm(name);
  const calls = (p) => [...NAME_KEYS, "brand"].some((k) => typeof p[k] === "string" && p[k].split(";").some((v) => norm(v) === want));
  const isPlace = (p) => (!!p.place && !MINOR_PLACES.has(p.place)) || p.boundary === "administrative";
  const pinnable = features.filter((f) => !["route", "route_master"].includes(f.properties?.type));
  const called = pinnable.filter((f) => calls(f.properties || {}));
  const places = namedPins(called.filter((f) => isPlace(f.properties)));
  if (places.length === 1) return { pin: places[0], choices: [] };
  // The likeliest first: called just that, a lot likelier for a place of that name (a
  // neighbourhood, a bay), less for anything else (a bar called "Louvre", over France, not
  // before the Musée du Louvre).
  const scoreOf = (f) => placeScore(f) + (calls(f.properties || {}) ? (namesAPlace(f.properties) ? EXACT_PLACE : EXACT) : 0);
  const choices = namedPins(pinnable, scoreOf).sort((a, b) => b.score - a.score).map(({ score, ...pin }) => pin);
  // One thing called just that, and the likeliest: that (a lone house called "Louvre" isn't).
  const exact = namedPins(called);
  if (exact.length === 1 && choices[0] && choices[0].lng === exact[0].lng && choices[0].lat === exact[0].lat) return { pin: exact[0], choices: [] };
  return choices.length === 1 ? { pin: choices[0], choices: [] } : { pin: null, choices };
}

// What a feature is, in a word or two: its main tag's value ("nature reserve").
const KIND_KEYS = ["amenity", "shop", "tourism", "leisure", "historic", "natural", "landuse", "building", "highway", "railway", "public_transport", "office", "place"];
const kindWord = (p) => { const k = KIND_KEYS.find((k) => p[k] && p[k] !== "yes"); return k ? String(p[k]).replace(/_/g, " ") : ""; };

/** A label for a pin dropped on a feature: its address, else its name, else "". */
export function pinLabelFor(props = {}) {
  if (props["addr:housenumber"] && props["addr:street"]) return `${props["addr:housenumber"]} ${props["addr:street"]}`;
  // (Or the whole of it: OSM's addr:full, or a name index's, in its country's order, #713.)
  if (props["addr:full"]) return props["addr:full"];
  return props.name || "";
}

/** The pin at a point: the point of a point feature, else where was clicked. */
export function pinAt(feature, lngLat) {
  const [lng, lat] = feature?.geometry?.type === "Point" ? feature.geometry.coordinates : lngLat;
  return { lng: round6(lng), lat: round6(lat), label: pinLabelFor(feature?.properties), note: "" };
}

/** What a pin is called in lists: its label, or "Pin 2". */
export const pinName = (pin, i) => pin.label || `Pin ${i + 1}`;

/** The pins as GeoJSON points, numbered from 1 (n), for the map and exports. */
export function pinsGeoJSON(pins = []) {
  return {
    type: "FeatureCollection",
    features: pins.map((p, i) => ({ type: "Feature", properties: { n: i + 1, label: p.label || "", note: p.note || "" }, geometry: { type: "Point", coordinates: [p.lng, p.lat] } })),
  };
}

const escXml = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

/** SVG markup for the pins (numbered circles, labelled), given a lngLat → px projector. */
export function pinsSVG(pins = [], P) {
  if (!pins.length) return [];
  const out = [`<g id="pins" font-family="sans-serif">`];
  pins.forEach((p, i) => {
    const [x, y] = P([p.lng, p.lat]);
    out.push(`<circle cx="${x}" cy="${y}" r="10" fill="${PIN_COLOR}" stroke="#fff" stroke-width="2"/>`,
      `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="11" font-weight="700" fill="#fff">${i + 1}</text>`);
    if (p.label) out.push(`<text x="${x + 14}" y="${y}" dominant-baseline="central" font-size="13" font-weight="600" fill="${PIN_COLOR}" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${escXml(p.label)}</text>`);
  });
  out.push(`</g>`);
  return out;
}

const kmFrom = (c, pin) => Math.hypot((pin.lng - c[0]) * 111.32 * Math.cos((c[1] * Math.PI) / 180), (pin.lat - c[1]) * 110.54);
// Names compared loosely: no accents, case or punctuation.
const looseName = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// What kinds of place people mean by name, roughly: worth more than a shop or a building.
const KIND_WEIGHT = [
  [3, { amenity: ["university", "college", "hospital", "library", "townhall", "arts_centre", "theatre", "stadium"], tourism: ["museum", "attraction", "zoo", "theme_park", "gallery"], leisure: ["park", "nature_reserve", "stadium", "golf_course", "marina"], railway: ["station"], aeroway: ["aerodrome"], historic: "*", boundary: ["protected_area"] }],
  [1.5, { amenity: ["school", "community_centre", "place_of_worship", "cinema", "marketplace"], shop: ["mall", "supermarket", "department_store"], leisure: ["sports_centre", "playground", "pitch", "garden"], landuse: ["retail", "education"], tourism: ["hotel"], place: "*" }],
];
const kindWeight = (p) => {
  for (const [w, kinds] of KIND_WEIGHT) for (const [k, vs] of Object.entries(kinds)) if (p[k] && (vs === "*" || vs.includes(p[k]))) return w;
  return 0;
};
// A feature's size in m² (0 for a point), from its box.
const areaOf = (g) => {
  if (!/Polygon/.test(g?.type || "")) return 0;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  return (e - w) * 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 110540;
};
/**
 * How likely a place is the one meant, by what it is: known to Wikipedia or
 * Wikidata (the strongest sign), the kind of place, and its size (a campus
 * over a building in it).
 */
export function placeScore(f) {
  const p = f.properties || {};
  const known = p.wikidata || p.wikipedia || p["brand:wikidata"] ? 4 : 0;
  const size = Math.max(0, Math.log10(Math.max(1, areaOf(f.geometry))) - 2) * 0.75; // 1,000 m² → 0.75; 1 km² → 3
  return known + kindWeight(p) + size;
}

/**
 * Places to pin whose name starts as typed, at the start of the name or of
 * one of its words ("huro" → Huron Natural Area), the likeliest first
 * (placeScore), those named just as typed before the rest. One choice per place (namedPins), at most `limit`.
 * A leading "the" may be left out of a name, but when it's typed, names that start with it come first.
 * With `near` ([lng, lat], the map's middle), nearer places are likelier: the nearest of a chain first.
 * @param {object[]} features  named features in the area (js/map/core/data.js namedFeatures)
 * @param {string} typed  what follows "pin "
 * @returns {{label: string, lng: number, lat: number, offer: string}[]}
 */
const EXACT_PLACE = 6, EXACT = 4;
// Whether a feature is a place its name is the name of (a town, a neighbourhood, a bay, an
// area), not a thing of it: a lone house or a field's name ("locality") isn't.
const MINOR_PLACES = new Set(["locality", "isolated_dwelling", "farm", "plot", "allotments"]);
const namesAPlace = (p) => (p.place && !MINOR_PLACES.has(p.place)) || !!p.natural || !!p.boundary;
const CODE = 2; // (nameSuggestions' rank of a place found by its code)
export function nameSuggestions(features, typed, limit = 8, { near = null } = {}) {
  // ("the" matched or not, "pin the library"; but a name that starts with it, as typed, first.)
  const full = looseName(typed), q = full.replace(/^the /, "");
  if (q.length < 2) return []; // (two letters: with the name index, js/main.js; three without)
  const ranked = new Map(); // brand or name -> [rank, features]
  const rankOf = (v) => { const n = looseName(v); return n.startsWith(q) ? 0 : n.includes(` ${q}`) ? 1 : Infinity; };
  // An airport's code ("YYZ", "CYYZ", "2OH9": the name index's, goblin-rs names CODES, #1325):
  // found only as all that's typed ("yes" no shop's word's start), and after every name found.
  const isCode = (p, v) => p.aeroway === "aerodrome" && /^[A-Z0-9]{3,4}$/.test(v);
  const byCode = new Set(), byName = new Set(); // brand or name: found by a code, by a name
  const codeOnly = (label) => byCode.has(label) && !byName.has(label);
  // Found by another of its names ("egg fou": Break, alt_name Egg Fountain, #331): that name, by its own.
  const also = new Map();
  for (const f of features) {
    const p = f.properties || {};
    if (!p.name && !p.brand) continue;
    let best = Math.min(rankOf(p.name), rankOf(p.brand));
    if (best === Infinity) {
      const other = NAME_KEYS.filter((k) => k !== "name" && typeof p[k] === "string").flatMap((k) => p[k].split(";")).map((v) => v.trim()).map((v) => [isCode(p, v) ? (looseName(v) === q ? CODE : Infinity) : rankOf(v), v]).sort((a, b) => a[0] - b[0])[0];
      if (!other || other[0] === Infinity) continue;
      best = other[0];
      for (const k of [p.name, p.brand]) if (k && !also.has(k)) also.set(k, other[1]);
    }
    const key = p.brand || p.name;
    for (const k of [p.name, p.brand]) if (k) (best === CODE ? byCode : byName).add(k);
    const had = ranked.get(key);
    if (had) (had[0] = Math.min(had[0], best)), had[1].push(f);
    else ranked.set(key, [best, [f]]);
  }
  // One choice per place, whichever of its names matched (the same address,
  // close by); the likeliest first, a little more when its name starts as typed.
  // Those named just as typed first: a neighbourhood's point ("pin james
  // bay") before the better-known shops called after it (issue #134).
  const called = (pin) => looseName(pin.also || pin.label);
  const starts = (pin) => called(pin).startsWith(full);
  // Named just as typed: likelier, a lot for a place of that name (a neighbourhood, a bay,
  // #134: before the shops called after it), less for anything else so called (a taxi stand
  // or a bar called "Louvre" not before the Musée du Louvre, over all of France).
  const exact = (f) => { const n = looseName(f.properties.name || f.properties.brand || ""); return n === q || n === full; };
  const scoreOf = (f) => placeScore(f) + (exact(f) ? (namesAPlace(f.properties) ? EXACT_PLACE : EXACT) : 0);
  return namedPins([...ranked.values()].flatMap(([, fs]) => fs), scoreOf)
    .map((pin) => (rankOf(pin.label) === Infinity && also.has(pin.label) ? { ...pin, also: also.get(pin.label) } : pin))
    // Nearer the map's middle, likelier (#351): a point less at 1 km, 2 at 3, 3.3 at 9, about 4.4 at 20.
    .map((pin) => (near ? { ...pin, score: pin.score - Math.log2(1 + kmFrom(near, pin)) } : pin))
    .sort((a, b) => codeOnly(a.label) - codeOnly(b.label) || (full !== q && starts(b) - starts(a)) || b.score + starts(b) - (a.score + starts(a)) || a.label.length - b.label.length || a.offer.localeCompare(b.offer))
    .slice(0, limit)
    .map(({ score, ...pin }) => pin);
}

/**
 * Pin suggestions as two lines (issue #129): the name, then what tells the
 * place apart, shown smaller: its address (from the suggestion's `offer`,
 * "Walmart, 335 Farmers Market Road"), else the streets it's near
 * (`streets`, by "lng,lat": js/map/core/streets.js, "near King Street West");
 * and its kind where namedPins added one ("(pharmacy)"). `street`: whether
 * it has no address, so its streets would help (not for a neighbourhood,
 * `area`: withAreaPlaces).
 * @param {{label: string, offer?: string, lng?: number, lat?: number}[]} items
 * @param {Map<string, string>} [streets]
 * @returns {{name: string, detail: string, street: boolean}[]}
 */
export function suggestionLines(items, streets = new Map()) {
  return items.map(({ label, offer, lng, lat, area, also }) => {
    // Found by another of its names: that too ("Break (Egg Fountain)").
    const named = (n) => (also ? `${n} (${also})` : n);
    if (!offer || !offer.startsWith(label)) return { name: named(offer || label), detail: "", street: false };
    let rest = offer.slice(label.length);
    const kind = / \(([^()]+)\)$/.exec(rest);
    if (kind) rest = rest.slice(0, kind.index);
    const addr = rest.replace(/^,\s*/, "");
    const street = !addr && typeof lng === "number" && !area;
    const where = addr || (street && streets.get(`${lng},${lat}`)) || "";
    return { name: named(label), detail: [where, kind?.[1]].filter(Boolean).join(" · "), street };
  });
}

// Places of a neighbourhood's size, in the place index's kinds.
const AREA_KINDS = new Set(["neighbourhood", "suburb", "quarter", "district", "borough", "ward"]);

/**
 * Pin suggestions with the neighbourhoods of the area whose name starts as
 * typed, from the place index (`places`: js/shared/places.js searchPlaces):
 * there are those OSM maps only as a boundary, which the features the
 * suggestions come from leave out (issue #131: Victoria's Downtown). They
 * come first, as what a place's name most likely means ("pin james" in
 * Victoria: James Bay), one named just as typed first; at most three. A
 * neighbourhood the features already have (one of that name in its box that
 * says it's a neighbourhood) isn't repeated; one that only shares its name
 * (James Bay, the bay) doesn't count. Its pin goes in the middle of its box,
 * and it says what it is ("Downtown (district)"); `area` marks it.
 */
export function withAreaPlaces(pins, places, typed, limit = 8) {
  const q = looseName(typed);
  const inBox = (x, [w, s, e, n]) => x.lng >= w && x.lng <= e && x.lat >= s && x.lat <= n;
  const areas = places
    .filter((p) => AREA_KINDS.has(p.kind) && p.bbox && looseName(p.name).startsWith(q))
    .filter((p) => !pins.some((x) => looseName(x.label) === looseName(p.name) && inBox(x, p.bbox) && [...AREA_KINDS].some((k) => x.offer?.endsWith(`(${k})`))))
    .map((p) => { const [w, s, e, n] = p.bbox; return { label: p.name, lng: round6((w + e) / 2), lat: round6((s + n) / 2), offer: `${p.name} (${p.kind})`, area: true }; });
  // Named just as typed first, then the others, before the features: at most three.
  const first = [...areas.filter((a) => looseName(a.label) === q), ...areas.filter((a) => looseName(a.label) !== q)].slice(0, 3);
  return [...first, ...pins].slice(0, limit);
}
