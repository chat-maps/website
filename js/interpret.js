// A chat message + the map -> the changed map: the whole path, shared by the
// app (js/main.js) and the prompt bench (tools/bench.mjs), so the bench
// tests what users get however the inside changes.

import { applyActions, describeSpec } from "./spec.js";
import { findPlaces, spotPlaces } from "./places.js";
import { spotThings, formatTags } from "./catalog.js";

/**
 * Change `spec` in place as the message asks.
 * @param {object} o
 * @param {object} o.catalog
 * @param {object} o.spec
 * @param {string} o.text  the user's message
 * @param {(mapDescription: string, text: string, hints: {places: string[], things: string[]}) => Promise<object>} o.ask  the model: returns its parsed reply
 * @param {number[]} [o.near]  [lon, lat] to prefer nearby places (the map centre)
 * @param {Function} [o.fetch]  for the place index
 * @returns {Promise<{reply: object, changes: {placesChanged: boolean, refetch: Set<string>, notes: string[], missingPlaces: string[]}}>}
 */
export async function interpret({ catalog, spec, text, ask, near, fetch }) {
  // The app finds the places and things the message names; the model decides what to do with them.
  const spotted = await spotPlaces(text, { near, fetch });
  const label = (p) => `${p.name}${p.context ? `, ${p.context}` : ""}`;
  const things = spotThings(catalog, text).map(({ words, concept }) => {
    const tags = formatTags(concept.tags, Infinity);
    const shown = spec.layers.find((l) => JSON.stringify(l.tags) === JSON.stringify(concept.tags));
    return `${words} (${tags}${shown ? `, shown by ${shown.id}` : ""})`;
  });
  const reply = await ask(describeSpec(spec), text, { places: spotted.map(label), things });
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
  return { reply, changes };
}
