// A chat message + the map -> the changed map: the whole path, shared by the
// app (js/main.js) and the prompt bench (tools/bench.mjs), so the bench
// tests what users get however the inside changes.

import { applyActions, describeSpec } from "./spec.js";
import { findPlaces } from "./places.js";

/**
 * Change `spec` in place as the message asks.
 * @param {object} o
 * @param {object} o.catalog
 * @param {object} o.spec
 * @param {string} o.text  the user's message
 * @param {(mapDescription: string, text: string) => Promise<object>} o.ask  the model: returns its parsed reply
 * @param {number[]} [o.near]  [lon, lat] to prefer nearby places (the map centre)
 * @param {Function} [o.fetch]  for the place index
 * @returns {Promise<{reply: object, changes: {placesChanged: boolean, refetch: Set<string>, notes: string[], missingPlaces: string[]}}>}
 */
export async function interpret({ catalog, spec, text, ask, near, fetch }) {
  const reply = await ask(describeSpec(spec), text);
  const changes = applyActions(catalog, spec, reply, text);
  changes.missingPlaces = [];
  if (changes.placesChanged) {
    // Places become place-index entries; with none found, the area is the map view.
    const { found, missing } = await findPlaces(spec.places, { near, fetch });
    spec.places = found;
    changes.missingPlaces = missing;
  }
  return { reply, changes };
}
