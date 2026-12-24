// The "map spec" is the single source of truth: the area + an ordered list of layers,
// each with an OSM tag query and a style. The parser (js/map/core/parse.js) proposes
// actions on it; applyActions carries them out.

import { resolveFeature, elementTypesFor, formatTags, parseTagGuess } from "./catalog.js";
import { defaultStyleFor, fieldPalette, describeSource, sourceFor, sourceName, restyleForSource } from "../plugins/index.js";
import { directedLayer } from "./direction.js";
import { isFilter } from "./where.js";
import { DEFAULT_COLORS, resolveColor, colorName } from "./colors.js";


let counter = 0;
export const newLayerId = () => `L${++counter}`;
export function syncCounter(spec) {
  for (const l of spec.layers) {
    const n = parseInt(String(l.id).replace(/^L/, ""), 10);
    if (n > counter) counter = n;
  }
}

// The area: `places` lists the places the map is bounded by, each an entry
// from the place index ({ osm, name, kind, context, bbox }) or, until it is
// looked up, the name as given. No places means the map view. `bbox` is
// the box the data was loaded for. `recent` holds the ids of the layers the
// last message added or changed, which "it", "them" or "actually purple"
// refer to.
/** A feature's OSM reference, "way/123", as kept in a layer's `exclude` list. */
export const featureRef = (props) => `${props["@type"]}/${props["@id"]}`;

/**
 * A layer's features without the ones it excludes (layer.exclude: [{ref,
 * name}], features clicked away: data bugs, odd ones out), and only those
 * `keep(props)` passes (its filters, js/map/core/where.js). The full set is
 * kept on the result as `_all`, to restore them from; `_filtered`: how
 * many in the area `keep` left out.
 */
export function withoutExcluded(fc, exclude = [], only = null, keep = null) {
  const all = fc._all || fc;
  if (!exclude.length && !only && !keep) return all;
  const out = new Set(exclude.map((e) => e.ref));
  let filtered = 0;
  const features = all.features.filter((f) => {
    if (out.has(featureRef(f.properties)) || (only && !only.has(featureRef(f.properties)))) return false;
    if (keep && !keep(f.properties)) { if (!f.properties._outside) filtered++; return false; }
    return true;
  });
  return { ...all, features, _all: all, _filtered: filtered };
}

// Layers of stops and platforms, which can show only the ones the map's routes stop at.
const STOP_TAGS = { highway: ["bus_stop"], public_transport: ["platform", "stop_position"], railway: ["tram_stop", "halt", "station", "platform"] };
export const isStopLayer = (l) => Object.entries(STOP_TAGS).some(([k, vs]) => [].concat(l.tags[k] ?? []).some((v) => vs.includes(v)));

/** The stops ("node/123") of the routes in these feature collections (js/gob: a route's @stops). */
export function routeStops(fcs) {
  const out = new Set();
  for (const fc of fcs) for (const f of fc?.features || []) for (const s of f.properties["@stops"] || []) out.add(s);
  return out;
}

export function emptySpec() {
  return { title: "Untitled map", places: [], bbox: null, layers: [], pins: [] };
}

export const placeName = (p) => (typeof p === "string" ? p : p.name);
export const describeArea = (spec) => spec.places.map(placeName).join(" + ") || "the map view";


// The colours a layer is drawn in: its own, and those of the field it's
// coloured by, its ski runs' difficulties or its routes' frequencies (a new
// layer's colour shouldn't be one of them: lifts in Easy runs' blue).
export function coloursShown(l) {
  return [l.style.color, ...(l.style.colorBy ? fieldPalette(l.style.colorBy) : [])];
}

// The first default colour not used yet (a number: by position, for fixed starts).
export function nextColor(used) {
  if (typeof used === "number") return DEFAULT_COLORS[used % DEFAULT_COLORS.length];
  const taken = new Set(used.map((c) => String(c).toLowerCase()));
  return DEFAULT_COLORS.find((c) => !taken.has(c.toLowerCase())) || DEFAULT_COLORS[used.length % DEFAULT_COLORS.length];
}

// A concept's own colour (parks in green: tools/curated.json "color"), when no
// layer shows it yet; else null.
export function hintedColor(concept, used) {
  const c = resolveColor(concept?.color);
  if (!c || !Array.isArray(used)) return null;
  return used.some((u) => String(u).toLowerCase() === c) ? null : c;
}

// `used`: the colours of the map's layers, so a new one gets another (or a position).
export function featureToLayer(catalog, feature, used) {
  const r = resolveFeature(catalog, feature.phrase || "", feature.osm || "", feature.concept);
  if (!r) return null;
  // Lines that are really polygons (boundaries) look better unfilled
  const isBoundary = r.tags.boundary !== undefined;
  return {
    id: newLayerId(),
    label: feature.phrase || r.conceptName,
    conceptId: r.conceptId,
    conceptName: r.conceptName,
    candidates: r.candidates,
    tags: r.tags,
    // Tags whose features it leaves out (trails: not the sidewalks).
    ...(r.not ? { not: r.not } : {}),
    // Other tag patterns it takes in too (groceries: markets).
    ...(r.also ? { also: r.also } : {}),
    types: r.types,
    // The tag guess the layer was made from, offered as an alternative when unsure.
    guess: feature.osm || "",
    // { sure, reasons }; dropped once the user picks or accepts a concept.
    match: r.match,
    style: {
      color: resolveColor(feature.color) || hintedColor(catalog.byId?.get(r.conceptId), used) || nextColor(used),
      width: 2,
      dash: isBoundary,
      fill: !isBoundary,
      labels: false,
      visible: true,
      ...ownStyle(r.tags, feature.color),
      arrows: directedLayer(r.tags),
      // Stops: only those of the routes on the map, when it has routes.
      ...(isStopLayer(r) ? { onRoutes: true } : {}),
    },
  };
}

// Features in colours of their own, unless a colour was said: routes in
// OSM's colours; others as their plugins colour them (ski runs by difficulty).
function ownStyle(tags, color) {
  if (resolveColor(color)) return { routeColors: false, colorBy: "" };
  return { routeColors: tags?.type === "route", colorBy: "", ...defaultStyleFor({ tags }) };
}

// A layer for features found by name (js/map/core/data.js findNamed), not a catalog concept.
// Labelled as OSM spells it: the brand ("McDonald's"), or the one name found.
export function namedLayer(name, { tags, types }, color, used) {
  const label = tags.brand || (typeof tags.name === "string" ? tags.name : name);
  return {
    id: newLayerId(),
    label,
    conceptId: null,
    conceptName: tags.brand ? `Brand “${tags.brand}”` : `Named “${name}”`,
    candidates: [],
    tags,
    types,
    guess: "",
    style: { color: resolveColor(color) || nextColor(used), width: 2, dash: false, fill: true, labels: false, visible: true, ...ownStyle(tags, color), arrows: directedLayer(tags), outline: true },
  };
}

/**
 * A layer whose features come from a plugin (js/map/plugins/: features), not
 * OpenStreetMap: `source` is { plugin, ...options }. It has no tags.
 */
export function pluginLayer(source, { label, about, color } = {}, used = []) {
  const name = about || label || source.plugin;
  return {
    id: newLayerId(),
    label: label || name,
    conceptId: null,
    conceptName: name,
    candidates: [],
    tags: {},
    source: { ...source },
    types: "nwr",
    guess: "",
    style: { color: resolveColor(color) || nextColor(used), width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: false, colorBy: "", ...defaultStyleFor({ source }), arrows: false, outline: true },
  };
}

/** What a layer shows, to tell two layers apart: its plugin source, or its tags. */
export const layerKey = (l) => JSON.stringify(l?.source ? { source: l.source } : l?.also?.length ? [l.tags, ...l.also] : l?.tags);

export function setConcept(catalog, layer, conceptId) {
  const c = catalog.byId.get(conceptId);
  if (!c) return layer;
  layer.conceptId = c.id;
  layer.conceptName = c.name;
  layer.tags = structuredClone(c.tags);
  delete layer.source;
  if (c.not) layer.not = structuredClone(c.not);
  else delete layer.not;
  if (c.also) layer.also = structuredClone(c.also);
  else delete layer.also;
  layer.types = elementTypesFor(layer.tags, c.geom);
  delete layer.match;
  return layer;
}

/** Use explicit tags instead of a catalog concept. */
export function setCustomTags(layer, tags) {
  layer.conceptId = null;
  layer.conceptName = "Custom tags";
  layer.tags = structuredClone(tags);
  delete layer.source;
  delete layer.not;
  delete layer.also;
  layer.types = elementTypesFor(layer.tags);
  delete layer.match;
  return layer;
}

export const isUnsure = (layer) => layer.match?.sure === false;

/**
 * Other things an unsure layer could be: catalog candidates that query
 * different tags, then the layer's own tag guess.
 * @returns {{ conceptId: string|null, name: string, tags: object }[]}
 */
export function alternativesFor(catalog, layer, max = 3) {
  const seen = new Set([JSON.stringify(layer.tags)]);
  const out = [];
  for (const id of layer.candidates || []) {
    const c = catalog.byId.get(id);
    if (!c || id === layer.conceptId || seen.has(JSON.stringify(c.tags))) continue;
    seen.add(JSON.stringify(c.tags));
    out.push({ conceptId: id, name: c.name, tags: c.tags });
    if (out.length === max) break;
  }
  const guess = parseTagGuess(layer.guess || "");
  if (Object.keys(guess).length && !seen.has(JSON.stringify(guess))) out.push({ conceptId: null, name: "Custom tags", tags: guess });
  return out;
}

export function applyAlternative(catalog, layer, alt) {
  return alt.conceptId ? setConcept(catalog, layer, alt.conceptId) : setCustomTags(layer, alt.tags);
}

// Compares the words of each name's first part, so "Kitchener, Ontario,
// Canada" and "Kitchener-Waterloo" match the place-index
// entries Kitchener and Waterloo.
const samePlaces = (a, b) => {
  // (Places of the index, a picked one among them: which ones, not their names.)
  const ids = (list) => list.every((p) => typeof p === "object" && p.osm) && [...new Set(list.map((p) => p.osm))].sort().join(" ");
  if (ids(a) && ids(b)) return ids(a) === ids(b);
  const key = (list) => [...new Set(list.flatMap((p) => placeName(p).split(",")[0].toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)))].sort().join(" ");
  return key(a) === key(b);
};

// What a replace should show. Given "replace X with Y", the reply may name
// X again (it resolves to what the layer already shows); then take Y
// from the message.
function newThing(catalog, a, layer, request) {
  const r = resolveFeature(catalog, a.what || "", a.osm || "");
  const same = !a.what || a.what.toLowerCase() === layer.label.toLowerCase() || (r && JSON.stringify(r.tags) === JSON.stringify(layer.tags));
  if (!same || a.concept) return { phrase: a.what, osm: a.osm, concept: a.concept };
  const m = /\b(?:with|for|to|into|by)\s+(?:the\s+)?(.+?)[\s.!?]*(?:\b(?:pls|please|thanks|thx)\b[\s.!?]*)?$/i.exec(request);
  return m ? { phrase: m[1], osm: "" } : { phrase: a.what, osm: a.osm };
}

// Width words -> pixels, given the current width.
export const LABEL_SIZE = 13;
const LABEL_SIZE_TO = {
  bigger: (x) => Math.min(32, Math.round(x * 1.3)),
  smaller: (x) => Math.max(8, Math.round(x / 1.3)),
};

const WIDTH_TO = {
  thinner: (w) => Math.max(0.5, Math.round(w * 0.6 * 2) / 2),
  thicker: (w) => Math.min(12, Math.max(w + 1, Math.round(w * 1.75 * 2) / 2)),
  thin: () => 1,
  normal: () => 2,
  bold: () => 4,
};

/**
 * Carry out a reply (js/map/core/parse.js) on the spec: { area, actions }.
 * `request` is the user's message, used as a check on the reply: an "add" sent
 * as a replace, labels nobody asked for.
 * @returns {{ placesChanged: boolean, refetch: Set<string>, refilter: Set<string>, notes: string[] }}
 *   refilter: layers whose loaded data is to be filtered again (their filters changed)
 */
export function applyActions(catalog, spec, { area, actions } = {}, request = "") {
  const ch = { placesChanged: false, refetch: new Set(), refilter: new Set(), notes: [] };
  const find = (id) => spec.layers.find((l) => l.id.toLowerCase() === String(id).trim().toLowerCase());
  const missing = (a) => ch.notes.push(`ignored a "${a.op}" for ${a.layer ? `layer "${a.layer}", which doesn't exist` : "no layer"}`);
  // A replace for a message that says to add is an add.
  const saysAdd = /\b(add|also|plus)\b/i.test(request) && !/\b(replace|instead|swap|change)\b/i.test(request);
  // Labels only when the message talks about labels or names.
  const saysLabels = /\b(label\w*|names?|named|text|font)\b/i.test(request);
  const unknownColor = (a) => a.color && !resolveColor(a.color) && ch.notes.push(`didn't recognise the colour "${a.color}"`);
  // A figure from a source plugin's data ("renters by census tract"): its layer, coloured by it.
  const figureLabel = (what, source) => `${what}${sourceName(source) ? ` by ${sourceName(source)}` : ""}`;
  const addFigure = (a) => {
    const { source, note } = sourceFor(a.source.plugin, a.source);
    if (note) ch.notes.push(note);
    const l = pluginLayer(source, { label: figureLabel(a.what, source) }, spec.layers.flatMap(coloursShown));
    const same = spec.layers.find((x) => layerKey(x) === layerKey(l));
    if (same) return a.colorBy ? figure({ layer: same.id, field: a.colorBy, what: a.what }) : ch.notes.push(`${same.id} already shows ${same.label}, so didn't add it again`);
    // (Kept by a heatmap, which draws its own field, for when it's shown as areas.)
    if (a.colorBy) l.style.colorBy = a.colorBy;
    spec.layers.push(l);
    touched.add(l.id);
    ch.refetch.add(l.id);
    ch.notes.push(`added ${l.id}: ${describeLayer(l)}${l.style.heat ? `, a heatmap of ${l.style.heat}` : a.colorBy ? `, coloured by ${a.colorBy}` : ""}`);
  };
  // Colour a source plugin's layer by another of its figures, or show it at another level.
  const figure = (a) => {
    const l = find(a.layer);
    if (!l) return missing(a);
    // An OpenStreetMap layer: coloured by a plugin's field ("colour by open now", issue #309).
    if (!l.source) {
      if (!a.field) return missing(a);
      Object.assign(l.style, { colorBy: a.field, routeColors: false });
      touched.add(l.id);
      return ch.notes.push(`${l.id}: coloured by ${a.what || a.field}`);
    }
    // Another level: the one said; else where the figure is best shown
    // (density: a heatmap); else, from a heatmap, where figures are shown.
    const { plugin, ...current } = l.source;
    // (Dots coloured by a figure: the figure's usual areas, as from a heatmap.)
    const asked = a.source || a.prefer || ((l.style.heat || l.style.dots) && a.field ? sourceFor(plugin).source : null);
    if (asked) {
      const { plugin: _, ...want } = asked;
      const { source, note } = sourceFor(plugin, { ...current, ...want });
      if (note) ch.notes.push(note);
      if (layerKey({ source }) !== layerKey(l)) {
        const old = l.source;
        l.source = source;
        restyleForSource(l, old);
        ch.refetch.add(l.id);
      }
    }
    const field = a.field || l.style.colorBy;
    l.style.colorBy = field;
    // (Named for its figure, a census layer; not a layer named otherwise, a sheet: keepLabel.)
    if (!a.keepLabel) l.label = figureLabel(a.what || l.label.replace(/ by .*$/, ""), l.source);
    touched.add(l.id);
    ch.notes.push(`${l.id}: ${l.style.dots ? describeSource(l.source) : `${l.style.heat ? `a heatmap of ${l.style.heat}` : `coloured by ${a.what || field}`}, ${describeSource(l.source)}`}`);
  };
  const add = (a) => {
    if (a.source) return addFigure(a);
    const used = spec.layers.flatMap(coloursShown);
    const l = a.found ? namedLayer(a.what, a.found, a.color, used) : featureToLayer(catalog, { phrase: a.what, osm: a.osm, color: a.color, concept: a.concept }, used);
    if (!l) return ch.notes.push(`couldn't match "${a.what}" to any OSM concept; try other words`);
    // Tags to use as they are (kinds merged by the parser), named for what they join.
    if (a.exact) { Object.assign(l, { tags: parseTagGuess(a.osm), conceptId: null, conceptName: a.exact, match: undefined }); delete l.not; delete l.also; }
    // Don't add again what the map already shows.
    const same = spec.layers.find((x) => layerKey(x) === layerKey(l));
    if (same) return ch.notes.push(`${same.id} already shows ${same.conceptName}, so didn't add it again`);
    unknownColor(a);
    if (a.labels === true && saysLabels) l.style.labels = true;
    if (a.dash === true) l.style.dash = true;
    // Style words said with it ("parks with no fill", "labels only", "thick").
    if (typeof a.fill === "boolean") l.style.fill = a.fill;
    if (typeof a.outline === "boolean") l.style.outline = a.outline;
    if (WIDTH_TO[a.width]) l.style.width = WIDTH_TO[a.width](l.style.width);
    if (a.byFrequency && l.tags.type === "route") Object.assign(l.style, { colorBy: "transit.freq", routeColors: false });
    if (isStopLayer(l) && typeof a.onRoutes === "boolean") l.style.onRoutes = a.onRoutes;
    spec.layers.push(l);
    touched.add(l.id);
    ch.refetch.add(l.id);
    ch.notes.push(`added ${l.id}: ${describeLayer(l)}`);
  };
  // For a style change; with one layer, "make it red" needs no id.
  const styled = (a) => {
    const l = find(a.layer) || (!a.layer && spec.layers.length === 1 ? spec.layers[0] : null);
    if (!l) missing(a);
    return l;
  };
  const replaced = new Set();
  const touched = new Set();
  // What the last message resized, for a bare "bigger" now (see parse.js).
  const lastSize = spec.lastSize;
  const sized = (actions || []).find((a) => a.op === "labelSize" || a.op === "width");

  for (const a of actions || []) {
    switch (a.op) {
      case "add":
        if (a.what || a.osm || a.source) add(a);
        break;
      case "colorBy":
        figure(a);
        break;
      case "replace": {
        if (saysAdd) {
          add(a);
          break;
        }
        const l = find(a.layer);
        if (!l) {
          missing(a);
          break;
        }
        const n = featureToLayer(catalog, newThing(catalog, a, l, request), 0);
        if (!n) {
          ch.notes.push(`couldn't match "${a.what}" to any OSM concept, so ${l.id} is unchanged`);
          break;
        }
        for (const k of ["label", "conceptId", "conceptName", "candidates", "tags", "types", "guess", "match"]) l[k] = n[k];
        delete l.source;
        if (!n.match) delete l.match;
        l.style.dash = n.style.dash;
        l.style.fill = n.style.fill;
        if (n.not) l.not = n.not;
        else delete l.not;
        if (n.also) l.also = n.also;
        else delete l.also;
        replaced.add(l.id);
        touched.add(l.id);
        ch.refetch.add(l.id);
        ch.notes.push(`replaced ${l.id} with ${describeLayer(l)}`);
        break;
      }
      case "remove": {
        const l = find(a.layer);
        if (!l) missing(a);
        else if (!replaced.has(l.id)) {
          spec.layers = spec.layers.filter((x) => x !== l);
          ch.notes.push(`removed ${l.id}`);
        }
        break;
      }
      case "color": {
        const l = styled(a);
        const color = resolveColor(a.color);
        unknownColor(a);
        if (l && color && (color !== l.style.color.toLowerCase() || l.style.routeColors || l.style.colorBy)) {
          l.style.routeColors = false; // one colour asked for: all its routes in it
          l.style.colorBy = "";
          ch.notes.push(`${l.id}: colour ${colorName((l.style.color = color))}`);
          touched.add(l.id);
        }
        break;
      }
      case "width": {
        const l = styled(a);
        if (l && WIDTH_TO[a.width]) {
          ch.notes.push(`${l.id}: width ${(l.style.width = WIDTH_TO[a.width](l.style.width))}`);
          touched.add(l.id);
        }
        break;
      }
      case "dash": {
        const l = styled(a);
        if (l && typeof a.on === "boolean" && !!l.style.dash !== a.on) {
          l.style.dash = a.on;
          ch.notes.push(`${l.id}: ${a.on ? "dashed" : "solid"}`);
          touched.add(l.id);
        }
        break;
      }
      case "fill": {
        const l = styled(a);
        if (l && typeof a.on === "boolean" && !!l.style.fill !== a.on) {
          l.style.fill = a.on;
          ch.notes.push(`${l.id}: ${a.on ? "filled" : "no fill"}`);
          touched.add(l.id);
        }
        break;
      }
      case "hillshade": {
        // The map's, not a layer's: on or off as asked (from then on, not by the area).
        if (typeof a.on === "boolean" && spec.hillshade !== a.on) {
          spec.hillshade = a.on;
          ch.notes.push(`hillshading ${a.on ? "on" : "off"}`);
        }
        break;
      }
      case "outline": {
        const l = styled(a);
        if (l && typeof a.on === "boolean" && (l.style.outline !== false) !== a.on) {
          l.style.outline = a.on;
          ch.notes.push(`${l.id}: ${a.on ? "border" : "no border"}`);
          touched.add(l.id);
        }
        break;
      }
      case "visible": {
        const l = styled(a);
        if (l && !!l.style.visible !== a.on) {
          l.style.visible = a.on;
          ch.notes.push(`${l.id}: ${a.on ? "shown" : "hidden"}`);
          touched.add(l.id);
        }
        break;
      }
      case "labelSize": {
        const l = styled(a);
        // A bare "bigger" right after resizing labels says it without "labels".
        if (l && (saysLabels || lastSize === "labelSize") && LABEL_SIZE_TO[a.size]) {
          l.style.labelSize = LABEL_SIZE_TO[a.size](l.style.labelSize || LABEL_SIZE);
          l.style.labels = true;
          ch.notes.push(`${l.id}: label size ${l.style.labelSize}`);
          touched.add(l.id);
        }
        break;
      }
      case "frequency": {
        // Shade routes by how often they run (js/map/plugins/transit/gtfs.js).
        const l = styled(a);
        if (l && l.tags.type !== "route") ch.notes.push(`${l.id} isn't a routes layer, so it can't be shaded by frequency`);
        else if (l && (l.style.colorBy === "transit.freq") !== a.on) {
          Object.assign(l.style, { colorBy: a.on ? "transit.freq" : "", routeColors: a.on ? false : l.style.routeColors });
          ch.notes.push(`${l.id}: ${a.on ? "shaded by frequency" : "not shaded by frequency"}`);
          touched.add(l.id);
        }
        break;
      }
      case "onRoutes": {
        // Only the stops the map's routes stop at.
        const l = styled(a);
        if (l && !isStopLayer(l)) ch.notes.push(`${l.id} isn't a layer of stops, so it can't show only the routes' stops`);
        else if (l && !!l.style.onRoutes !== a.on) {
          l.style.onRoutes = a.on;
          ch.notes.push(`${l.id}: ${a.on ? "only stops on the map's routes" : "every stop"}`);
          touched.add(l.id);
        }
        break;
      }
      case "pin": {
        // A place marked by hand (js/map/core/pins.js): numbered in order.
        const pins = (spec.pins ||= []);
        const dup = pins.findIndex((p) => p.lng === a.pin.lng && p.lat === a.pin.lat);
        if (dup >= 0) ch.notes.push(`pin ${dup + 1} is already there`);
        else {
          pins.push({ note: "", ...a.pin });
          ch.notes.push(`pinned ${pins.length}: ${a.pin.label || "a spot"}`);
        }
        break;
      }
      case "clear": {
        const layers = spec.layers.length, pins = a.pins ? (spec.pins || []).length : 0;
        spec.layers = [];
        if (a.pins) spec.pins = [];
        const what = [layers && `${layers} layer${layers > 1 ? "s" : ""}`, pins && `${pins} pin${pins > 1 ? "s" : ""}`].filter(Boolean).join(" and ");
        ch.notes.push(what ? `cleared the map: removed ${what} (the area stays; “undo” brings them back)` : "the map is already empty");
        break;
      }
      case "unpin": {
        const pins = spec.pins || [];
        if (!pins.length) ch.notes.push("there are no pins");
        for (const i of [...new Set(a.indexes)].sort((x, y) => y - x)) {
          const [p] = pins.splice(i, 1);
          if (p) ch.notes.push(`removed pin ${i + 1}${p.label ? `: ${p.label}` : ""}`);
        }
        for (const n of a.missing || []) ch.notes.push(`there's no pin ${n}`);
        if (a.ambiguous) ch.notes.push(`pins ${a.ambiguous.map((i) => i + 1).join(" and ")} both match: say which number`);
        if (a.unknown) ch.notes.push(`no pin is called “${a.unknown}”`);
        // Numbers are positions: the pins after a removed one move up.
        const first = Math.min(...a.indexes);
        if (a.indexes.length === 1 && first < pins.length) {
          const n = first + 1, m = pins.length;
          ch.notes.push(n === m ? `pin ${n + 1} is now pin ${n}` : `pins ${n + 1}–${m + 1} are now ${n}–${m}`);
        } else if (a.indexes.length > 1 && first < pins.length) ch.notes.push(`the pins left are numbered 1–${pins.length}`);
        break;
      }
      case "relabel": {
        const p = (spec.pins || [])[a.indexes[0]];
        if (p) {
          ch.notes.push(`renamed pin ${a.indexes[0] + 1}${p.label ? ` (${p.label})` : ""} to “${a.label}”`);
          p.label = a.label;
        }
        for (const n of a.missing || []) ch.notes.push(`there's no pin ${n}`);
        if (a.ambiguous) ch.notes.push(`pins ${a.ambiguous.map((i) => i + 1).join(" and ")} both match: say which number`);
        if (a.unknown) ch.notes.push(`no pin is called “${a.unknown}”`);
        break;
      }
      case "bins": {
        // How a layer's number colours are cut into ranges (js/map/plugins/index.js binsOf): what's said changes, the rest stays.
        const l = find(a.layer);
        if (!l) {
          missing(a);
          break;
        }
        const was = l.style.bins || {};
        const method = a.method || was.method || "quantile";
        const count = a.count || was.count;
        if (method === "quantile" && !count) delete l.style.bins;
        else l.style.bins = { method, ...(count ? { count } : {}) };
        ch.notes.push(`${l.id}: ${method === "equal" ? "ranges of the same width" : "about as many areas in each range"}${count ? `, ${count} ranges` : ""}`);
        ch.refilter.add(l.id);
        touched.add(l.id);
        break;
      }
      case "where": {
        // A layer's filters (js/map/core/where.js), as they're to be: `what` says the change.
        const l = find(a.layer);
        if (!l) missing(a);
        else {
          const where = (a.where || []).filter(isFilter);
          if (where.length) l.where = where;
          else delete l.where;
          ch.notes.push(`${l.id}: ${a.what || (where.length ? "filtered" : "every filter off")}`);
          ch.refilter.add(l.id);
          touched.add(l.id);
        }
        break;
      }
      case "labels": {
        const l = styled(a);
        if (l && saysLabels && typeof a.on === "boolean" && !!l.style.labels !== a.on) {
          l.style.labels = a.on;
          ch.notes.push(`${l.id}: labels ${a.on ? "on" : "off"}`);
          touched.add(l.id);
        }
        break;
      }
    }
  }

  // The area replaces the current one, unless it only repeats it. A place
  // already in it (kept: "add Châtel") stays as it is, not looked up again
  // by its name: a ski area added from an offer isn't in the place index.
  const labelOf = (p) => (typeof p === "string" ? p : `${p.name}${p.context ? `, ${p.context}` : ""}`);
  const places = (area || []).map((p) => (typeof p === "object" ? p : String(p).trim())).filter(Boolean)
    .map((name) => (typeof name === "object" ? spec.places.find((p) => p.osm === name.osm) || name : spec.places.find((p) => typeof p === "object" && labelOf(p) === name) || name));
  if (places.length && !samePlaces(places, spec.places)) {
    spec.places = places;
    spec.bbox = null;
    ch.placesChanged = true;
    ch.notes.push(`area → ${places.map(labelOf).join("; ")}`);
  }
  if (sized) spec.lastSize = sized.op;
  else if (actions?.length) delete spec.lastSize;
  const recent = [...touched].filter((id) => spec.layers.some((l) => l.id === id));
  if (recent.length) spec.recent = recent;
  else if (spec.recent) spec.recent = spec.recent.filter((id) => spec.layers.some((l) => l.id === id));
  // Until someone names the map, its title follows its layers.
  if (!spec.titleSet) spec.title = spec.layers.map((l) => l.label).join(", ") || emptySpec().title;
  return ch;
}

// What a layer actually queries: "roads" → All roads (highway=motorway|trunk|primary|…)
export function describeLayer(layer) {
  const base = `"${layer.label}" → ${layer.conceptName} (${layer.source ? describeSource(layer.source) : formatTags(layer.tags, 3, layer.not, layer.also)})`;
  return isUnsure(layer) ? `⚠ ${base}\n  not sure: ${layer.match.reasons.join("; ")}` : base;
}
