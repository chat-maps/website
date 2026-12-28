// A chat message + the map -> the changed map: the whole path, shared by the
// app (js/main.js) and the bench (tools/bench.mjs), so the bench tests what
// users get.

import { applyActions } from "./spec.js";
import { findPlaces, spotPlaces, normalize, DESTINATIONS } from "../../shared/places.js";

// Kinds of place that can share their name with a park in them.
const NEIGHBOURHOODS = new Set(["district", "neighbourhood", "suburb", "quarter", "borough", "ward"]);
import { search, tokenize, GENERIC, spotThings } from "./catalog.js";
import { parseRequest } from "./parse.js";
import { resolveColor } from "./colors.js";
import { parseAddress, numberLast, addressMatches, pinRemoval, pinRename, pinNameIn, pinsForName } from "./pins.js";
import { sourceIn, labelFor, dotsIn, fieldsFor } from "../plugins/index.js";
import { filterRequest, colorRequest, colourByAt, withoutNumberWords, withoutYesWords } from "./where.js";
import { binsRequest } from "./bins.js";

/**
 * Change `spec` in place as the message asks.
 * @param {object} o
 * @param {object} o.catalog
 * @param {object} o.spec
 * @param {string} o.text  the user's message
 * @param {number[]} [o.near]  [lon, lat] to prefer nearby places (the map centre)
 * @param {Function} [o.fetch]  for the place index
 * @param {(name: string, spec: object|null) => Promise<object|null>} [o.lookup]  finds features by
 *   name in the area (js/map/core/data.js findNamed), for a message read as "show <a name>"
 * @param {(name: string, spec: object) => Promise<object|null>} [o.lookupPin]  as `lookup`, for a
 *   name to pin ("pin casa loma"), where a name index answers it (js/main.js)
 * @param {(number: string, bbox: number[]|null, street: string) => Promise<object[]>} [o.findAddress]  features with
 *   that house number in the box (null: the area; js/map/core/data.js findAddress), to pin an address
 * @param {(layer: object) => object[]} [o.fields]  a layer's resolved fields (js/map/plugins/), for filters
 *   on them ("only 3+ beds": js/map/core/where.js)
 * @param {object[]} [o.picked]  places picked from the suggestions as the message was typed (place-index
 *   entries, issue #82): each is the place its name means in the message, still said there
 * @returns {Promise<{reply: object, by: "parser"|"nobody", suggestions: object[], pinChoices: object[], filterChoices: object[],
 *   changes: {placesChanged: boolean, refetch: Set<string>, notes: string[], missingPlaces: string[], downtown: boolean}}>}
 *   downtown: the message asked for the area's downtown ("downtown calgary"), for the app to pick.
 *   by "nobody": the message wasn't understood; `suggestions` are catalog concepts its words point to.
 *   filterChoices: filters its words could mean, one per field ({ layer, where, what, label }), or
 *   fields to colour by ({ layer, colorBy, what, label }), to offer.
 */
export async function interpret(opts) {
  const { catalog, spec, text, near, fetch, lookup, lookupPin = null, findAddress, fields, picked = [] } = opts;
  // A link to data a plugin reads (a Google Sheet) is a layer of it, whatever else the message says (below).
  const given = sourceIn(text);
  // "cafes open now" (issue #102): a filter on a thing the message also asks
  // for, not on a layer already there. The thing's layer is added (the
  // message without the filter's words), then the filter put on it.
  // "Colour by" a field ("colour by open now"): colours, never a filter on its
  // classes' words (issue #309). On a layer there, or one the message adds
  // ("cafes coloured by chain": cafes, then coloured).
  const colourAt = !given && fields ? colourByAt(text) : -1;
  if (colourAt >= 0) {
    const colour = (out, c) => {
      const more = applyActions(catalog, spec, { area: [], actions: [{ op: "colorBy", layer: c.layer, field: c.field, what: c.what, keepLabel: true }] }, text);
      if (!out) return { reply: { area: [], actions: [] }, changes: { ...more, missingPlaces: [] }, pinChoices: [], filterChoices: [], by: "parser", suggestions: [] };
      out.changes.notes.push(...more.notes);
      return out;
    };
    // Things it asks for that aren't on the map, by a field they'd have: added, then coloured.
    const rest = text.slice(0, colourAt).trim();
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    const fresh = rest ? spotThings(catalog, rest).map((h) => h.concept).filter((k) => !spec.layers.some((l) => same(l.tags, k.tags))) : [];
    const would = fresh.map((k, i) => { const layer = { id: `new${i}`, label: k.name, tags: k.tags }; return { layer, fields: fieldsFor(layer) }; });
    const cNew = would.length ? colorRequest(text, would) : null;
    if (cNew && !cNew.choices) {
      const before = new Set(spec.layers.map((l) => l.id));
      const out = await interpret({ ...opts, text: rest });
      // (Its fields as resolved, or, before its data's read, as its plugins give them.)
      const added = spec.layers.filter((l) => !before.has(l.id) && [...(fields(l) || []), ...fieldsFor(l)].some((f) => f.key === cNew.field));
      if (!added.length) return out;
      for (const l of added) colour(out, { ...cNew, layer: l.id });
      return out;
    }
    const c = !fresh.length ? colorRequest(text, spec.layers.map((layer) => ({ layer, fields: fields(layer) || [] })), spec.recent || []) : null;
    if (c && !c.choices) return colour(null, c);
  }
  const onNew = !given && fields ? filterOnNew(catalog, spec, text) : null;
  if (onNew) {
    const before = new Set(spec.layers.map((l) => l.id));
    const out = await interpret({ ...opts, text: onNew.rest });
    // On each layer added that has the field ("restaurants and cafes open now": both).
    for (const layer of spec.layers.filter((l) => !before.has(l.id))) {
      const f = filterRequest(text, [{ layer, fields: fieldsFor(layer) }]);
      if (!f || f.choices) continue;
      const more = applyActions(catalog, spec, { area: [], actions: [{ op: "where", layer: f.layer, where: f.where, what: f.what }] }, text);
      out.changes.notes.push(...more.notes);
      for (const id of more.refetch || []) out.changes.refetch?.add(id);
    }
    return out;
  }
  // A filter on a layer's fields ("only houses without a date sold"): just that.
  const filter = !given && fields ? filterRequest(text, spec.layers.map((layer) => ({ layer, fields: fields(layer) || [] })), spec.recent || []) : null;
  if (filter) {
    const reply = filter.choices ? { area: [], actions: [] } : { area: [], actions: [{ op: "where", layer: filter.layer, where: filter.where, what: filter.what }] };
    const changes = applyActions(catalog, spec, reply, text);
    if (filter.choices) changes.notes.push(`“${text.trim()}”: ${filter.ask}`);
    return { reply, changes: { ...changes, missingPlaces: [] }, pinChoices: [], filterChoices: filter.choices || [], by: "parser", suggestions: [] };
  }
  // How a layer coloured by a number cuts it into ranges ("use equal steps", "7 ranges"): just that.
  const bins = !given && fields ? binsRequest(text, spec.layers.map((layer) => ({ layer, fields: fields(layer) || [] })), spec.recent || []) : null;
  if (bins) {
    const reply = { area: [], actions: [{ op: "bins", ...bins }] };
    const changes = applyActions(catalog, spec, reply, text);
    return { reply, changes: { ...changes, missingPlaces: [] }, pinChoices: [], filterChoices: [], by: "parser", suggestions: [] };
  }
  // Counts as dots ("renters and owners as dots in Victoria"): a dots layer, and the places said.
  const dots = given ? null : dotsIn(text);
  const spotted = given ? [] : withPicked(await spotPlaces(text, { near, fetch }), picked, text);
  const label = (p) => `${p.name}${p.context ? `, ${p.context}` : ""}`;
  // "pin 35 Dekay St" is an address to pin, and "pin kaufman lofts" a name
  // to pin, whatever else their words could be.
  const address = given || dots ? null : parseAddress(text);
  const pinWanted = given || dots ? null : pinNameIn(text);
  // A park, university, ski area or protected area is a thing to show, like any other
  // named one ("show mclennan park"), not the area: unless said as a place ("parks in
  // mclennan park", "ski runs at chicopee"; "go to …" is below). So is a neighbourhood
  // when something there has its name: Kitchener's Victoria Park is both.
  const cued = (p) => new RegExp(`\\b(?:in|at|near|around)\\s+(?:the\\s+)?${(p.said || normalize(p.name)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(normalize(text));
  const asThings = lookup ? spotted.filter((p) => (DESTINATIONS.has(p.kind) || NEIGHBOURHOODS.has(p.kind)) && !cued(p)) : [];
  const toParse = spotted.filter((p) => !asThings.includes(p));
  let parsed = given || address?.explicit || pinWanted ? null : parseRequest(catalog, spec, text, toParse);
  // "downtown calgary": the place's downtown, picked by the app (js/map/core/downtown.js).
  const downtown = !!parsed?.downtown;
  // A dots layer on the map already: it shows these instead, unless "also"/"add" is said.
  if (dots) {
    const shown = spec.layers.findLast((l) => l.source?.plugin === dots.source.plugin && l.source.level === dots.source.level);
    const action = shown && !/\b(also|add|too|plus|as\s+well)\b/i.test(text) ? { op: "colorBy", layer: shown.id, source: dots.source, field: dots.field, what: dots.what } : { op: "add", source: dots.source, what: dots.what };
    // ("renters and owners" are no layer the parser knows, so it may read
    // nothing at all: the places spotted are still the area.)
    parsed = { area: parsed?.area?.length ? parsed.area : spotted.map(label), actions: [action] };
  }
  // "move the map to chatel", "go to guelph and waterloo", "map of paris":
  // the area, wherever those places are (spotting alone takes only nearby
  // or well-known ones).
  const moveTo = !given && !dots && !address?.explicit && !pinWanted && MOVE_TO.exec(text.trim());
  // ("map of …" may be of things, "a map of cafes": only if not otherwise read.)
  if (moveTo && (!/^\W*(?:a\s+|the\s+)?map\s+of\b/i.test(text) || !parsed?.actions.length)) parsed = { area: moveTo[1].split(/\s+(?:and|&)\s+|\s*;\s*/i).filter(Boolean), actions: [] };
  // A layer needs a name lookup's tags, not the features it found.
  const forLayer = (found) => found && (({ features, ...rest }) => rest)(found);
  // Places become place-index entries (the spotted ones as they are); with
  // none found, the area is the map view.
  let missingPlaces = [];
  let placesSet = false;
  // The area as it was: an address with a town ("35 dekay, kitchener") sets
  // the area only on a map without one.
  const placesAtStart = spec.places;
  const bboxAtStart = spec.bbox;
  let notFound = null;
  const setPlaces = async () => {
    // (A picked place by its name too: "zoom to Waterloo" is the Waterloo picked.)
    const named = spec.places.map((p) => spotted.find((s) => typeof p === "string" && (label(s).toLowerCase() === p.toLowerCase() || (s.picked && normalize(s.name) === normalize(p)))) || p);
    const { found, missing } = await findPlaces(named, { near, fetch });
    spec.places = found.map(({ picked: _, ...p }) => p);
    missingPlaces = missing;
    placesSet = true;
  };
  // A name to look up, in the area: when the message names places, those
  // are set first ("show mcdonalds in Victoria, BC").
  // `maybe`: things side by side tried as a name first ("bike lanes"),
  // which the app may skip (js/main.js: a big place not yet offered its parts).
  const findName = async (name, area, { maybe = false, kind = false, like } = {}) => {
    if (!lookup) return null;
    if (area.length) {
      applyActions(catalog, spec, { area, actions: [] }, text);
      await setPlaces();
    }
    return lookup(name, spec, { maybe, kind, like });
  };
  // Maybe a name ("burger king"): if features in the area have it, show those.
  if (parsed?.alsoName) {
    const { name, color, area, kind } = parsed.alsoName;
    const found = await findName(name, area, { maybe: true, kind });
    if (found) parsed = { area, actions: [{ op: "add", what: name, found: forLayer(found), color }] };
    else delete parsed.alsoName;
  }
  if (parsed?.lookup) {
    const { name, color, like } = parsed.lookup;
    // Words the parser doesn't know, in the plural ("walmarts"): the places
    // are named in the singular. (Not for known things tried as a name,
    // "grocery stores", which would find "… Grocery Store".)
    const near = (await findName(name, parsed.area, { like })) || (/[a-z]s$/i.test(name) ? await lookup(name.replace(/['’]?s$/i, ""), spec, { like }) : null);
    // A park (say) the message names, found in the area by that name exactly (not
    // "Wilfrid Laurier University - Faculty of Social Work" for the university)? Else
    // the area it'd have been (there, or with it added: "add …"), and it shown there.
    const exactly = (f) => asThings.some((p) => normalize(f?.tags?.name || "") === normalize(p.name));
    const found = near && (!asThings.length || exactly(near)) ? near : null;
    const before = !found && asThings.length ? parseRequest(catalog, spec, text, spotted) : null;
    const there = before?.area?.length ? await findName(name, before.area, { like }) : null;
    if (found) parsed = { area: parsed.area, actions: [{ op: "add", what: name, found: forLayer(found), color }] };
    else if (there) parsed = { area: before.area, actions: [{ op: "add", what: name, found: forLayer(there), color }] };
    else if (before?.area?.length) parsed = (({ lookup: _, ...rest }) => rest)(before);
    else if (near) parsed = { area: parsed.area, actions: [{ op: "add", what: name, found: forLayer(near), color }] };
    // Nothing called that, but it reads as an address ("35 dekay, kitchener,
    // on"): the address, below, with the area as it was.
    else if (address && findAddress) {
      parsed = null;
      if (placesSet) Object.assign(spec, { places: placesAtStart, bbox: bboxAtStart });
      placesSet = false;
      missingPlaces = [];
    } else if (placesSet) { parsed = { area: parsed.area, actions: [] }; notFound = name; }
    else parsed = null;
  }
  // Pins to remove ("remove pin 2", "remove 35 dekay"): when it says "pin",
  // or names a pin and isn't otherwise removing a layer.
  const unpin = given || dots ? null : pinRemoval(text, spec.pins);
  if (unpin && (unpin.explicit || !parsed?.actions.some((a) => a.op === "remove"))) parsed = { area: [], actions: [{ op: "unpin", ...unpin }] };
  // A new name for a pin ("rename 96 blucher to Brenden's house").
  const rename = given || dots ? null : pinRename(text, spec.pins);
  if (rename && (rename.explicit || !parsed)) parsed = { area: [], actions: [{ op: "relabel", ...rename }] };
  // An address to pin ("pin 35 Dekay St"): with a pin verb, always; else
  // when nothing else read the message ("35 dekay"). A town after a comma
  // is where to look, and the map's area too if it has none yet.
  let pinChoices = [];
  let pinNote = null;
  const pinAddress = async (address) => {
    const asked = address.last ? `${address.street} ${address.number}` : `${address.number} ${address.street}`;
    parsed = { area: [], actions: [] };
    pinNote = null;
    const where = address.place ? (await findPlaces([address.place], { near, fetch })).found[0] : null;
    if (address.place && !where) pinNote = `couldn't find the place “${address.place}”`;
    else {
      if (where && !placesAtStart.length) parsed.area = [address.place];
      const found = await findAddress(address.number, where?.bbox || null, address.street);
      const matches = addressMatches(found || [], address);
      if (!found) pinNote = `the area is too big to look for ${asked}: zoom in, or add its town after a comma`;
      else if (matches.length === 1) parsed.actions.push({ op: "pin", pin: matches[0] });
      else if (matches.length) pinChoices = matches;
      else pinNote = `couldn't find ${asked} ${address.place ? `in ${where.name}` : "in the area"}`;
    }
  };
  if (address && findAddress && (address.explicit || !parsed)) await pinAddress(address);
  // A name to pin ("pin kaufman lofts"): looked up in the area like "show …".
  if (pinWanted && lookup) {
    parsed = { area: [], actions: [] };
    let asked = pinWanted;
    const find = lookupPin || lookup; // (a name index's, if any: js/main.js)
    let found = await find(asked, spec);
    if (!found && /[a-z]s$/i.test(asked)) found = await find((asked = asked.replace(/['’]?s$/i, "")), spec);
    const { pin, choices } = pinsForName(found?.features || [], asked);
    if (pin) parsed.actions.push({ op: "pin", pin: (({ offer, ...rest }) => rest)(pin) });
    else if (choices.length) pinChoices = choices;
    else pinNote = `couldn't find “${pinWanted}” in the area`;
    // (Not a name: an address with its number last, "pin Friedrichstraße 43"?)
    const last = pinNote && findAddress && numberLast(text);
    if (last) await pinAddress(last);
  }
  // A link to data a plugin reads: a layer of it, named after it (the
  // sheet's title). Read now, so a sheet that can't be opened is said here.
  let sourceNote = null;
  if (given) {
    parsed = { area: [], actions: [] };
    try {
      parsed.actions.push({ op: "add", source: given, what: (await labelFor(given, { fetch })) || given.plugin });
    } catch (err) {
      sourceNote = err.message;
    }
  }
  // Not understood otherwise: colour by a layer's field by its label ("colour houses by price": a sheet's column).
  let colorChoices = [];
  if (!parsed && fields) {
    const c = colorRequest(text, spec.layers.map((layer) => ({ layer, fields: fields(layer) || [] })), spec.recent || []);
    if (c?.choices) { parsed = { area: [], actions: [] }; colorChoices = c.choices; }
    else if (c) parsed = { area: [], actions: [{ op: "colorBy", layer: c.layer, field: c.field, what: c.what, keepLabel: true }] };
  }
  const reply = parsed || { area: [], actions: [] };
  const placesBefore = spec.places;
  // A place picked is the one its name says, so the area changes even when
  // its name is the area's ("go to Waterloo" from Waterloo, Belgium: #301).
  const asPicked = (name) => spotted.find((s) => s.picked && (label(s).toLowerCase() === String(name).toLowerCase() || normalize(s.name) === normalize(name))) || name;
  const changes = applyActions(catalog, spec, { ...reply, area: (reply.area || []).map(asPicked) }, text);
  if (changes.placesChanged) {
    await setPlaces();
    // Say the places found ("Châtel, Auvergne-Rhône-Alpes, France"), not as typed.
    const i = changes.notes.findIndex((n) => n.startsWith("area → "));
    // Moving to nowhere found ("move the map to xyzzy"): the area stays.
    if (moveTo && !spec.places.length) {
      spec.places = placesBefore;
      changes.placesChanged = false;
      if (i >= 0) changes.notes.splice(i, 1);
    } else if (i >= 0 && spec.places.length) changes.notes[i] = `area → ${spec.places.map((p) => (typeof p === "string" ? p : label(p))).join("; ")}`;
  }
  else if (placesSet) {
    // Set already, for the lookup: say so here.
    changes.placesChanged = true;
    changes.notes.push(`area → ${spec.places.map((p) => (typeof p === "string" ? p : label(p))).join("; ")}`);
  }
  changes.missingPlaces = missingPlaces; // (after the lookup above, which sets it)
  changes.downtown = downtown && !!parsed;
  if (notFound) changes.notes.push(`nothing called “${notFound}” in the area`);
  if (pinNote) changes.notes.push(pinNote);
  if (sourceNote) changes.notes.push(sourceNote);
  if (pinChoices.length) changes.notes.push(`${pinChoices.length} places match “${pinWanted || `${address.number} ${address.street}`}”: which one?${pinChoices.length > 8 ? " (the first 8)" : ""}`);
  pinChoices = pinChoices.slice(0, 8);
  if (colorChoices.length) changes.notes.push(`“${text.trim()}”: which of these?`);
  return { reply, changes, pinChoices, filterChoices: colorChoices, by: parsed ? "parser" : "nobody", suggestions: parsed ? [] : suggest(catalog, text, spec) };
}

// A filter's cue words ("only", "hide"), which go with its words.
const FILTER_CUES = new Set(["only", "just", "keep", "limit", "filter", "narrow", "that", "are", "is", "which"]);

/**
 * A filter the message puts on a thing it asks for that isn't on the map
 * yet ("cafes open now": open now, on cafes), worked out on the layers they'd
 * be (their plugins' fields, from their tags alone): { rest: the message
 * without the filter's words ("cafes") }, else null.
 */
function filterOnNew(catalog, spec, text) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fresh = spotThings(catalog, text).map((h) => h.concept).filter((c) => !spec.layers.some((l) => same(l.tags, c.tags)));
  if (!fresh.length) return null;
  const would = fresh.map((c, i) => { const layer = { id: `new${i}`, label: c.name, tags: c.tags }; return { layer, fields: fieldsFor(layer) }; });
  // (What it's to have may be a thing of its own, by a longer name: "bars with outdoor seating".)
  const asked = would.map((w) => ({ w, f: filterRequest(text, [w]) })).find(({ w, f }) => f && !f.choices && f.where.some((x) => w.fields.find((y) => y.key === x.field)?.yes));
  const f = asked?.f || filterRequest(text, would);
  if (!f || f.choices) return null;
  // Its words: the field's name, the values kept, and the cues.
  const fs = would.find((w) => w.layer.id === f.layer).fields;
  const drop = new Set(FILTER_CUES);
  for (const w of f.where) {
    const field = fs.find((x) => x.key === w.field);
    const said = [field?.label, ...(field?.classes || []).filter((c) => [].concat(w.value).includes(c.value)).map((c) => c.label)];
    for (const t of said) for (const word of String(t || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) drop.add(word);
  }
  // (A number's comparison, the number and its units: "over 3000 m".)
  let left = String(text);
  for (const w of f.where) { const field = fs.find((x) => x.key === w.field); if (field?.type === "number" && typeof w.value === "number") left = withoutNumberWords(left, field); else if (field?.yes) left = withoutYesWords(left, field); }
  const rest = (left.match(/[\p{L}\p{N}]+|[^\p{L}\p{N}]+/gu) || []).filter((t) => !drop.has(t.toLowerCase())).join("").replace(/\s+/g, " ").trim();
  return rest && rest !== text.trim() ? { rest } : null;
}

/**
 * "Did you mean" buttons for a message that wasn't understood: catalog
 * concepts its words point to, best first. Words that ask for nothing (show,
 * please) don't count. A removal ("remove the thingies") offers instead the
 * map's layers to remove ({ remove: layer id, name }): those its words point
 * to, else every layer. Other messages that name a layer on the map ("make
 * the ski lifts darker") offer that layer's settings ({ edit: layer id, name }),
 * not concepts to add.
 */
export function suggest(catalog, text, spec = null, limit = 4) {
  if (spec && isRemoval(text)) return removable(spec, text);
  const named = spec ? layersNamed(spec, text) : [];
  if (named.length) return named.map((l) => ({ edit: l.id, name: layerName(l) }));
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

const REMOVING = /^\s*(?:(?:please|pls|can you|could you)\s+)*(?:remove|delete|drop|hide|clear|get rid of|take (?:off|away|out)|lose|ditch|no more)\b/i;
const isRemoval = (text) => REMOVING.test(text);

const layerName = (l) => l.label || l.conceptName || l.id;

// The map's layers the message's words point to (its name, its kind, its
// tags' values), most words first.
function layersNamed(spec, text) {
  const words = new Set(tokenize(text.replace(REMOVING, "")).filter((w) => !ASKING.has(w)));
  return spec.layers
    .map((l) => {
      const said = new Set(tokenize([l.label, l.conceptName, ...Object.values(l.tags || {}).flat().filter((v) => v !== "*").map((v) => String(v).replace(/_/g, " "))].join(" ")));
      return { l, s: [...words].filter((w) => said.has(w)).length };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.l);
}

function removable(spec, text) {
  const hits = layersNamed(spec, text);
  return (hits.length ? hits : spec.layers).map((l) => ({ remove: l.id, name: layerName(l) }));
}

// The places spotted in a message, with those picked as it was typed: a
// picked place is the one its name means, wherever it is, in place of any
// spotted in its words. Only those still named in the message count.
function withPicked(spotted, picked, text) {
  const said = ` ${normalize(text)} `;
  const named = picked.filter((p) => said.includes(` ${normalize(p.name)} `)).map((p) => ({ ...p, picked: true }));
  const within = (s) => named.some((p) => ` ${normalize(p.name)} `.includes(` ${normalize(s.said || s.name)} `) || p.osm === s.osm);
  return [...named, ...spotted.filter((s) => !within(s))].sort((a, b) => said.indexOf(` ${normalize(a.said || a.name)} `) - said.indexOf(` ${normalize(b.said || b.name)} `));
}

const MOVE_TO = /^(?:please\s+|can you\s+|could you\s+)*(?:(?:move|go|switch|change|jump|pan|fly|zoom|recent(?:er|re)|cent(?:er|re)|take\s+me|take\s+us|bring\s+me)(?:\s+(?:the\s+)?(?:map|area|view|it))?\s+(?:over\s+|back\s+)?(?:to|on)|goto|(?:a\s+|the\s+)?map\s+of|(?:set\s+|change\s+)?(?:the\s+)?area\s*(?:to|:|=))\s+(.+?)[\s.!?]*$/i;

const ASKING = new Set(tokenize("please can could would you me i we want like see where what about some hey um add put get find give need make"));
