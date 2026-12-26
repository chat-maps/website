// The place being typed at the end of a chat message, to suggest places
// from the place index as you type (issue #82): after a word that sets the
// area ("parks in wat", "cafés near kit"), one that moves the map ("zoom to
// tor", "map of cha"), "add" ("add wat"), or "and" after one of those
// ("parks in guelph and kitch"). A comma doesn't start another: "waterloo,
// ont" is Waterloo in Ontario. After "add", layers are suggested too
// (layerSuggestions); places go first unless the words read as a layer as
// spelt (placesFirst).

import { parseRequest } from "./parse.js";
import { tokenize } from "./catalog.js";
import { normalize } from "../../shared/places.js";
import { emptySpec } from "./spec.js";
import { resolveColor } from "./colors.js";

// Words that move the map, as js/map/core/interpret.js MOVE_TO reads them.
const MOVE = String.raw`(?:(?:move|go|switch|change|jump|pan|fly|zoom|recent(?:er|re)|cent(?:er|re)|take\s+me|take\s+us|bring\s+me)(?:\s+(?:the\s+)?(?:map|area|view|it))?\s+(?:over\s+|back\s+)?(?:to|on)|goto|(?:a\s+|the\s+)?map\s+of|(?:set\s+|change\s+)?(?:the\s+)?area\s*(?:to|:|=))`;
const LEAD = String.raw`^\s*(?:please\s+|can\s+you\s+|could\s+you\s+)*`;
const TRIGGERS = [
  ["move", new RegExp(`${LEAD}${MOVE}\\s+`, "i")],
  ["add", new RegExp(`${LEAD}add\\s+`, "i")],
];
const PLACE_WORD = /(?:^|\s)(?:in|at|near|around)\s+/gi;
const AND = /\s+(?:and|&)\s+/gi;

/**
 * The place being typed at the end of `text`, or null: { start, typed, after }.
 * `start`: where its name starts in `text`; `after`: "move", "add", "in"
 * (a place word) or "and" (another place after one of those).
 */
export function placeSlot(text) {
  const s = String(text);
  const ends = []; // [index where a name would start, after]
  for (const [after, re] of TRIGGERS) {
    const m = re.exec(s);
    if (m) ends.push([m[0].length, after]);
  }
  for (const m of s.matchAll(PLACE_WORD)) ends.push([m.index + m[0].length, "in"]);
  if (!ends.length) return null;
  const [start, after] = ends.sort((a, b) => b[0] - a[0])[0];
  let at = start, kind = after;
  // "in guelph and kitch": the last of a list of places.
  for (const m of s.slice(start).matchAll(AND)) at = start + m.index + m[0].length, kind = "and";
  const typed = s.slice(at);
  // A name, not yet a sentence: two letters or more, a few words at most.
  if (typed.replace(/[^\p{L}\p{N}]/gu, "").length < 2 || typed.trim().split(/\s+/).length > 5 || /^\s/.test(typed)) return null;
  // A colour, as the chat reads it ("lakes in blue", "parks in light green"): no place, or
  // Enter would send Blue Springs. ("in red deer" is a place still: only a colour whole.)
  if (kind === "in" && resolveColor(typed)) return null;
  return { start: at, typed, after: kind };
}

/**
 * Whether places go first in the suggestions for this slot, the first
 * highlighted for Enter: yes, but not after "add" when the words typed
 * already read as a layer, spelt as the catalog spells them ("add parks":
 * the parks layer first, not Parks, Louisiana). A reading that guesses at a
 * misspelling doesn't count: "add paris" is Paris, not parks, as a word
 * spelt right is never taken for a misspelling elsewhere (js/map/core/catalog.js
 * `words`).
 */
export function placesFirst(slot, catalog) {
  if (slot.after !== "add" || !catalog) return true;
  const spelt = tokenize(slot.typed).every((w) => catalog.words.has(w));
  return !(spelt && parseRequest(catalog, emptySpec(), `add ${slot.typed}`)?.actions?.length);
}

/**
 * Layers to suggest after "add" (issue #82), so a list of places doesn't
 * hide that "add par…" could be parks: catalog entries whose name, or a
 * word of it, or (the app's own) one of their terms, starts as typed ("par" → Parks,
 * Parking; "groc" → Grocery stores; "bike la" → Bike lanes and cycleways).
 * The app's own (curated) entries first, then a name over a term, then the
 * shorter name.
 */
export function layerSuggestions(catalog, typed, limit = 3) {
  const q = normalize(typed);
  if (q.length < 2 || !catalog) return [];
  const rank = (c) => {
    const name = normalize(c.name);
    if (name.startsWith(q)) return 0;
    if (` ${name}`.includes(` ${q}`)) return 1;
    // (Terms only for the app's own: iD's are loose, "torrent" for a stream.)
    if (c.prio && (c.terms || []).some((t) => normalize(t).startsWith(q))) return 2;
    return null;
  };
  return catalog.concepts
    .map((c) => ({ c, r: rank(c) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => (b.c.prio || 0) - (a.c.prio || 0) || a.r - b.r || a.c.name.length - b.c.name.length || a.c.name.localeCompare(b.c.name))
    .slice(0, limit)
    .map((x) => x.c);
}
