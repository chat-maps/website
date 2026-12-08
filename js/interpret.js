// A chat message + the map -> the changed map: the whole path, shared by the
// app (js/main.js) and the bench (tools/bench.mjs), so the bench tests what
// users get.

import { applyActions } from "./spec.js";
import { findPlaces, spotPlaces } from "./places.js";
import { search, tokenize, GENERIC } from "./catalog.js";
import { parseRequest } from "./parse.js";
import { resolveColor } from "./colors.js";

/**
 * Change `spec` in place as the message asks.
 * @param {object} o
 * @param {object} o.catalog
 * @param {object} o.spec
 * @param {string} o.text  the user's message
 * @param {number[]} [o.near]  [lon, lat] to prefer nearby places (the map centre)
 * @param {Function} [o.fetch]  for the place index
 * @param {(name: string, spec: object|null) => Promise<object|null>} [o.lookup]  finds features by
 *   name in the area (js/data.js findNamed), for a message read as "show <a name>"
 * @returns {Promise<{reply: object, by: "parser"|"nobody", suggestions: object[],
 *   changes: {placesChanged: boolean, refetch: Set<string>, notes: string[], missingPlaces: string[]}}>}
 *   by "nobody": the message wasn't understood; `suggestions` are catalog concepts its words point to.
 */
export async function interpret({ catalog, spec, text, near, fetch, lookup }) {
  const spotted = await spotPlaces(text, { near, fetch });
  const label = (p) => `${p.name}${p.context ? `, ${p.context}` : ""}`;
  let parsed = parseRequest(catalog, spec, text, spotted);
  if (parsed?.lookup) {
    const { name, color } = parsed.lookup;
    const found = lookup && (await lookup(name, parsed.area.length ? null : spec));
    parsed = found ? { area: parsed.area, actions: [{ op: "add", what: name, found, color }] } : null;
  }
  const reply = parsed || { area: [], actions: [] };
  const changes = applyActions(catalog, spec, reply, text);
  changes.missingPlaces = [];
  if (changes.placesChanged) {
    // Places become place-index entries (the spotted ones as they are); with
    // none found, the area is the map view.
    const named = spec.places.map((p) => spotted.find((s) => typeof p === "string" && label(s).toLowerCase() === p.toLowerCase()) || p);
    const { found, missing } = await findPlaces(named, { near, fetch });
    spec.places = found;
    changes.missingPlaces = missing;
  }
  return { reply, changes, by: parsed ? "parser" : "nobody", suggestions: parsed ? [] : suggest(catalog, text) };
}

/**
 * Catalog concepts a message's words point to, best first, for "did you
 * mean" buttons when it wasn't understood. Words that ask for nothing
 * (show, please) don't count.
 */
export function suggest(catalog, text, limit = 4) {
  const words = tokenize(text).filter((w) => !ASKING.has(w) && !GENERIC.has(w) && !resolveColor(w));
  if (!words.length) return [];
  const { results } = search(catalog, words.join(" "), "", 12);
  const seen = new Set();
  const out = [];
  for (const { c, s } of results) {
    const keys = [JSON.stringify(c.tags), c.name.toLowerCase()];
    if (s < 4 || keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(c);
    if (out.length === limit) break;
  }
  return out;
}

const ASKING = new Set(tokenize("please can could would you me i we want like see where what about some hey um add put get find give need make"));
