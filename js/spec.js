// The "map spec" is the single source of truth: the area + an ordered list of layers,
// each with an OSM tag query and a style. The model only proposes actions on it.

import { resolveFeature, elementTypesFor, formatTags, parseTagGuess } from "./catalog.js";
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
// looked up, the name the model gave. No places means the map view. `bbox` is
// the box the data was loaded for. `recent` holds the ids of the layers the
// last message added or changed, which "it", "them" or "actually purple"
// refer to.
export function emptySpec() {
  return { title: "Untitled map", places: [], bbox: null, layers: [] };
}

export const placeName = (p) => (typeof p === "string" ? p : p.name);
export const describeArea = (spec) => spec.places.map(placeName).join(" + ") || "the map view";


export function featureToLayer(catalog, feature, index) {
  const r = resolveFeature(catalog, feature.phrase || "", feature.osm || "");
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
    types: r.types,
    // The model's own tag guess, offered as an alternative when unsure.
    guess: feature.osm || "",
    // { sure, reasons }; dropped once the user picks or accepts a concept.
    match: r.match,
    style: {
      color: resolveColor(feature.color) || DEFAULT_COLORS[index % DEFAULT_COLORS.length],
      width: 2,
      dash: isBoundary,
      fill: !isBoundary,
      labels: false,
      visible: true,
      routeColors: r.tags.type === "route" && !resolveColor(feature.color),
    },
  };
}

// A layer for features found by name (js/data.js findNamed), not a catalog concept.
export function namedLayer(name, { tags, types }, color, index) {
  return {
    id: newLayerId(),
    label: name,
    conceptId: null,
    conceptName: `Named “${name}”`,
    candidates: [],
    tags,
    types,
    guess: "",
    style: { color: resolveColor(color) || DEFAULT_COLORS[index % DEFAULT_COLORS.length], width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: tags.type === "route" && !resolveColor(color) },
  };
}

export function setConcept(catalog, layer, conceptId) {
  const c = catalog.byId.get(conceptId);
  if (!c) return layer;
  layer.conceptId = c.id;
  layer.conceptName = c.name;
  layer.tags = structuredClone(c.tags);
  layer.types = elementTypesFor(layer.tags, c.geom);
  delete layer.match;
  return layer;
}

/** Use explicit tags instead of a catalog concept. */
export function setCustomTags(layer, tags) {
  layer.conceptId = null;
  layer.conceptName = "Custom tags";
  layer.tags = structuredClone(tags);
  layer.types = elementTypesFor(layer.tags);
  delete layer.match;
  return layer;
}

export const isUnsure = (layer) => layer.match?.sure === false;

/**
 * Other things an unsure layer could be: catalog candidates that query
 * different tags, then the model's own tag guess.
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
// Canada" and "Kitchener-Waterloo" from the model match the place-index
// entries Kitchener and Waterloo.
const samePlaces = (a, b) => {
  const key = (list) => [...new Set(list.flatMap((p) => placeName(p).split(",")[0].toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)))].sort().join(" ");
  return key(a) === key(b);
};

// What a replace should show. Given "replace X with Y", the model sometimes
// names X again (it resolves to what the layer already shows); then take Y
// from the message.
function newThing(catalog, a, layer, request) {
  const r = resolveFeature(catalog, a.what || "", a.osm || "");
  const same = !a.what || a.what.toLowerCase() === layer.label.toLowerCase() || (r && JSON.stringify(r.tags) === JSON.stringify(layer.tags));
  if (!same) return { phrase: a.what, osm: a.osm };
  const m = /\b(?:with|for|to|into|by)\s+(?:the\s+)?(.+?)[\s.!?]*(?:\b(?:pls|please|thanks|thx)\b[\s.!?]*)?$/i.exec(request);
  return m ? { phrase: m[1], osm: "" } : { phrase: a.what, osm: a.osm };
}

// Width words from the model -> pixels, given the current width.
const WIDTH_TO = {
  thinner: (w) => Math.max(0.5, Math.round(w * 0.6 * 2) / 2),
  thicker: (w) => Math.min(12, Math.max(w + 1, Math.round(w * 1.75 * 2) / 2)),
  thin: () => 1,
  normal: () => 2,
  bold: () => 4,
};

/**
 * Carry out the model's reply (see js/llm.js) on the spec: { area, actions }.
 * `request` is the user's message, used to catch an "add" the model sent as
 * a replace.
 * @returns {{ placesChanged: boolean, refetch: Set<string>, notes: string[] }}
 */
export function applyActions(catalog, spec, { area, actions } = {}, request = "") {
  const ch = { placesChanged: false, refetch: new Set(), notes: [] };
  const find = (id) => spec.layers.find((l) => l.id.toLowerCase() === String(id).trim().toLowerCase());
  const missing = (a) => ch.notes.push(`ignored a "${a.op}" for ${a.layer ? `layer "${a.layer}", which doesn't exist` : "no layer"}`);
  // The model sometimes replaces a layer when asked to add one.
  const saysAdd = /\b(add|also|plus)\b/i.test(request) && !/\b(replace|instead|swap|change)\b/i.test(request);
  // The model turns labels on for almost every layer; only follow it when
  // the message talks about labels or names.
  const saysLabels = /\b(label\w*|names?|named)\b/i.test(request);
  const unknownColor = (a) => a.color && !resolveColor(a.color) && ch.notes.push(`didn't recognise the colour "${a.color}"`);
  const add = (a) => {
    const l = a.found ? namedLayer(a.what, a.found, a.color, spec.layers.length) : featureToLayer(catalog, { phrase: a.what, osm: a.osm, color: a.color }, spec.layers.length);
    if (!l) return ch.notes.push(`couldn't match "${a.what}" to any OSM concept; try other words, or add it under Manual controls`);
    // The model sometimes adds again what the map already shows.
    const same = spec.layers.find((x) => JSON.stringify(x.tags) === JSON.stringify(l.tags));
    if (same) return ch.notes.push(`${same.id} already shows ${same.conceptName}, so didn't add it again`);
    unknownColor(a);
    if (a.labels === true && saysLabels) l.style.labels = true;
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

  for (const a of actions || []) {
    switch (a.op) {
      case "add":
        if (a.what || a.osm) add(a);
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
        if (!n.match) delete l.match;
        l.style.dash = n.style.dash;
        l.style.fill = n.style.fill;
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
        if (l && color && (color !== l.style.color.toLowerCase() || l.style.routeColors)) {
          l.style.routeColors = false; // one colour asked for: all its routes in it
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
      case "labels": {
        const l = styled(a);
        if (l && saysLabels && typeof a.on === "boolean") {
          l.style.labels = a.on;
          ch.notes.push(`${l.id}: labels ${a.on ? "on" : "off"}`);
          touched.add(l.id);
        }
        break;
      }
    }
  }

  // The area replaces the current one, unless the model only repeated it.
  // It sometimes packs several places into one string with ";".
  // Entries still holding the prompt's template ("Province or State") are dropped.
  const places = (area || []).flatMap((p) => String(p).split(";")).map((p) => p.trim()).filter((p) => p && !/province or state|,\s*country$/i.test(p));
  if (places.length && !samePlaces(places, spec.places)) {
    spec.places = places;
    spec.bbox = null;
    ch.placesChanged = true;
    ch.notes.push(`area → ${places.join("; ")}`);
  }
  const recent = [...touched].filter((id) => spec.layers.some((l) => l.id === id));
  if (recent.length) spec.recent = recent;
  else if (spec.recent) spec.recent = spec.recent.filter((id) => spec.layers.some((l) => l.id === id));
  if (spec.title === emptySpec().title && spec.layers.length) spec.title = spec.layers.map((l) => l.label).join(", ");
  return ch;
}

// What a layer actually queries: "roads" → All roads (highway=motorway|trunk|primary|…)
export function describeLayer(layer) {
  const base = `"${layer.label}" → ${layer.conceptName} (${formatTags(layer.tags)})`;
  return isUnsure(layer) ? `⚠ ${base}\n  not sure: ${layer.match.reasons.join("; ")}` : base;
}

// Compact description of the spec for the model's prompt.
export function describeSpec(spec) {
  // Written as the model is asked to write places ("Places named" in js/llm.js), which it copies.
  const area = spec.places.map((p) => (typeof p === "string" ? p : `${p.name}${p.context ? `, ${p.context}` : ""}`)).join("; ") || "the map view";
  const lines = [`title: ${spec.title}`, `area: ${area}`];
  if (!spec.layers.length) lines.push("layers: none yet");
  else lines.push("layers:");
  for (const l of spec.layers) {
    lines.push(
      `- ${l.id}: "${l.label}" = ${l.conceptName}; color ${colorName(l.style.color)}${l.style.labels ? ", labelled" : ""}${l.style.visible ? "" : ", hidden"}${spec.recent?.includes(l.id) ? " (changed by the last message)" : ""}`
    );
  }
  return lines.join("\n");
}
