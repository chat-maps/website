// A chat message + the map -> the changed map: the whole path, shared by the
// app (js/main.js) and the bench (tools/bench.mjs), so the bench tests what
// users get.

import { applyActions } from "./spec.js";
import { findPlaces, spotPlaces } from "./places.js";
import { search, tokenize, GENERIC } from "./catalog.js";
import { parseRequest } from "./parse.js";
import { resolveColor } from "./colors.js";
import { parseAddress, addressMatches, pinRemoval, pinRename } from "./pins.js";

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
 * @param {(number: string, bbox: number[]|null) => Promise<object[]>} [o.findAddress]  features with
 *   that house number in the box (null: the area; js/data.js findAddress), to pin an address
 * @returns {Promise<{reply: object, by: "parser"|"nobody", suggestions: object[], pinChoices: object[],
 *   changes: {placesChanged: boolean, refetch: Set<string>, notes: string[], missingPlaces: string[]}}>}
 *   by "nobody": the message wasn't understood; `suggestions` are catalog concepts its words point to.
 */
export async function interpret({ catalog, spec, text, near, fetch, lookup, findAddress }) {
  const spotted = await spotPlaces(text, { near, fetch });
  const label = (p) => `${p.name}${p.context ? `, ${p.context}` : ""}`;
  // "pin 35 Dekay St" is an address to pin, whatever else its words could be.
  const address = parseAddress(text);
  let parsed = address?.explicit ? null : parseRequest(catalog, spec, text, spotted);
  // Places become place-index entries (the spotted ones as they are); with
  // none found, the area is the map view.
  let missingPlaces = [];
  let placesSet = false;
  let notFound = null;
  const setPlaces = async () => {
    const named = spec.places.map((p) => spotted.find((s) => typeof p === "string" && label(s).toLowerCase() === p.toLowerCase()) || p);
    const { found, missing } = await findPlaces(named, { near, fetch });
    spec.places = found;
    missingPlaces = missing;
    placesSet = true;
  };
  // A name to look up, in the area: when the message names places, those
  // are set first ("show mcdonalds in Victoria, BC").
  const findName = async (name, area) => {
    if (!lookup) return null;
    if (area.length) {
      applyActions(catalog, spec, { area, actions: [] }, text);
      await setPlaces();
    }
    // "walmarts": the places are named "Walmart".
    const found = await lookup(name, spec);
    return found || !/[a-z]s$/i.test(name) ? found : lookup(name.replace(/['’]?s$/i, ""), spec);
  };
  // Maybe a name ("burger king"): if features in the area have it, show those.
  if (parsed?.alsoName) {
    const { name, color, area } = parsed.alsoName;
    const found = await findName(name, area);
    if (found) parsed = { area, actions: [{ op: "add", what: name, found, color }] };
    else delete parsed.alsoName;
  }
  if (parsed?.lookup) {
    const { name, color } = parsed.lookup;
    const found = await findName(name, parsed.area);
    if (found) parsed = { area: parsed.area, actions: [{ op: "add", what: name, found, color }] };
    else if (placesSet) { parsed = { area: parsed.area, actions: [] }; notFound = name; }
    else parsed = null;
  }
  // Pins to remove ("remove pin 2", "remove 35 dekay"): when it says "pin",
  // or names a pin and isn't otherwise removing a layer.
  const unpin = pinRemoval(text, spec.pins);
  if (unpin && (unpin.explicit || !parsed?.actions.some((a) => a.op === "remove"))) parsed = { area: [], actions: [{ op: "unpin", ...unpin }] };
  // A new name for a pin ("rename 96 blucher to Brenden's house").
  const rename = pinRename(text, spec.pins);
  if (rename && (rename.explicit || !parsed)) parsed = { area: [], actions: [{ op: "relabel", ...rename }] };
  // An address to pin ("pin 35 Dekay St"): with a pin verb, always; else
  // when nothing else read the message ("35 dekay"). A town after a comma
  // is where to look, without changing the map's area.
  let pinChoices = [];
  let pinNote = null;
  if (address && findAddress && (address.explicit || !parsed)) {
    const asked = `${address.number} ${address.street}`;
    parsed = { area: [], actions: [] };
    const where = address.place ? (await findPlaces([address.place], { near, fetch })).found[0] : null;
    if (address.place && !where) pinNote = `couldn't find the place “${address.place}”`;
    else {
      const matches = addressMatches(await findAddress(address.number, where?.bbox || null), address);
      if (matches.length === 1) parsed.actions.push({ op: "pin", pin: matches[0] });
      else if (matches.length) pinChoices = matches;
      else pinNote = `couldn't find ${asked} ${address.place ? `in ${where.name}` : "in the area"}`;
    }
  }
  const reply = parsed || { area: [], actions: [] };
  const changes = applyActions(catalog, spec, reply, text);
  changes.missingPlaces = missingPlaces;
  if (changes.placesChanged) await setPlaces();
  else if (placesSet) {
    // Set already, for the lookup: say so here.
    changes.placesChanged = true;
    changes.notes.push(`area → ${spec.places.map((p) => (typeof p === "string" ? p : label(p))).join("; ")}`);
  }
  if (notFound) changes.notes.push(`nothing called “${notFound}” in the area`);
  if (pinNote) changes.notes.push(pinNote);
  if (pinChoices.length) changes.notes.push(`${pinChoices.length} places match “${address.number} ${address.street}”: which one?`);
  return { reply, changes, pinChoices, by: parsed ? "parser" : "nobody", suggestions: parsed ? [] : suggest(catalog, text) };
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
