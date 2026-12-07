// The "map spec" is the single source of truth: the area + an ordered list of layers,
// each with an OSM tag query and a style. The LLM only ever proposes changes to it.

import { resolveFeature, elementTypesFor, formatTags, parseTagGuess } from "./catalog.js";

export const PALETTE = ["#d1495b", "#2e86ab", "#3c896d", "#edae49", "#7b4b94", "#e07a3f", "#4f5d75", "#00798c"];

const WIDTH = { low: 1, normal: 2, high: 3.5 };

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
// the box the data was loaded for.
export function emptySpec() {
  return { title: "Untitled map", places: [], bbox: null, layers: [] };
}

export const placeName = (p) => (typeof p === "string" ? p : p.name);
export const describeArea = (spec) => spec.places.map(placeName).join(" + ") || "the map view";

const isHex = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);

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
      color: isHex(feature.color) ? feature.color : PALETTE[index % PALETTE.length],
      width: WIDTH[feature.emphasis] || 2,
      dash: isBoundary,
      fill: !isBoundary,
      labels: feature.labels === true,
      visible: true,
    },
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

// Place names as a clean list: the model sometimes packs several into one
// string ("Kitchener, Ontario, Canada; Waterloo, Ontario, Canada").
export function normalizePlaces(places) {
  return (places || []).flatMap((p) => String(p).split(";")).map((p) => p.trim()).filter(Boolean);
}

// Compares by the first part of each name, so "Kitchener, Ontario, Canada"
// from the model matches the place-index entry "Kitchener".
const samePlaces = (a, b) => {
  const key = (list) => JSON.stringify(list.map((p) => placeName(p).split(",")[0].toLowerCase().replace(/\s+/g, " ").trim()).sort());
  return key(a) === key(b);
};

// Apply the LLM's structured edit object to the spec. Returns a list of what changed.
export function applyEdits(catalog, spec, edits) {
  const changes = { placesChanged: false, refetch: new Set(), notes: [] };
  if (edits.title) spec.title = edits.title;
  // The model often repeats the current places instead of leaving the list empty.
  const places = normalizePlaces(edits.places);
  if (places.length && !samePlaces(places, spec.places)) {
    spec.places = places;
    spec.bbox = null;
    changes.placesChanged = true;
    changes.notes.push(`area → ${places.join("; ")}`);
  }
  // Swap what a layer shows, keeping its id and style.
  const replaced = new Set();
  for (const r of edits.replace || []) {
    const l = spec.layers.find((x) => x.id === r.layer);
    if (!l || !r.phrase) continue;
    const n = featureToLayer(catalog, { phrase: r.phrase, osm: r.osm }, 0);
    if (!n) {
      changes.notes.push(`couldn't match "${r.phrase}" to any OSM concept, so ${l.id} is unchanged`);
      replaced.add(l.id); // don't let a paired "remove" delete it either
      continue;
    }
    for (const k of ["label", "conceptId", "conceptName", "candidates", "tags", "types", "guess", "match"]) l[k] = n[k];
    if (!n.match) delete l.match;
    l.style.dash = n.style.dash;
    l.style.fill = n.style.fill;
    replaced.add(l.id);
    changes.refetch.add(l.id);
    changes.notes.push(`replaced ${l.id} with ${describeLayer(l)}`);
  }
  for (const id of edits.remove || []) {
    if (replaced.has(id)) continue; // models sometimes list a replaced layer here too
    const before = spec.layers.length;
    spec.layers = spec.layers.filter((l) => l.id !== id);
    if (spec.layers.length < before) changes.notes.push(`removed ${id}`);
  }
  for (const r of edits.restyle || []) {
    const l = spec.layers.find((x) => x.id === r.layer);
    if (!l) continue;
    if (isHex(r.color)) l.style.color = r.color;
    if (r.width > 0) l.style.width = Math.min(12, r.width);
    if (r.dash === "dashed") l.style.dash = true;
    if (r.dash === "solid") l.style.dash = false;
    if (r.visible === "hide") l.style.visible = false;
    if (r.visible === "show") l.style.visible = true;
    if (r.labels === "show") l.style.labels = true;
    if (r.labels === "hide") l.style.labels = false;
    changes.notes.push(`restyled ${l.id}`);
  }
  for (const f of edits.add || []) {
    const l = featureToLayer(catalog, f, spec.layers.length);
    if (l) {
      spec.layers.push(l);
      changes.refetch.add(l.id);
      changes.notes.push(`added ${l.id}: ${describeLayer(l)}`);
    } else if (f.phrase) {
      changes.notes.push(`couldn't match "${f.phrase}" to any OSM concept`);
    }
  }
  return changes;
}

export function specFromParse(catalog, parsed) {
  const spec = emptySpec();
  spec.title = parsed.title || "Untitled map";
  spec.places = normalizePlaces(parsed.places);
  (parsed.features || []).forEach((f, i) => {
    const l = featureToLayer(catalog, f, i);
    if (l) spec.layers.push(l);
  });
  return spec;
}

// What a layer actually queries: "roads" → All roads (highway=motorway|trunk|primary|…)
export function describeLayer(layer) {
  const base = `"${layer.label}" → ${layer.conceptName} (${formatTags(layer.tags)})`;
  return isUnsure(layer) ? `⚠ ${base}\n  not sure: ${layer.match.reasons.join("; ")}` : base;
}

// Report how the model's parsed request was interpreted: the concept each
// phrase resolved to, not the model's raw tag guess (which the catalog may
// have overridden), plus the phrases that matched nothing.
export function describeInterpretation(parsed, spec) {
  const labels = new Set(spec.layers.map((l) => l.label));
  const lines = spec.layers.map((l) => `• ${describeLayer(l)}`);
  const unmatched = (parsed.features || []).filter((f) => f.phrase && !labels.has(f.phrase)).map((f) => `"${f.phrase}"`);
  if (unmatched.length) lines.push(`• no OSM concept found for ${unmatched.join(", ")}; try rephrasing or add them manually`);
  lines.push(`Area: ${describeArea(spec)}`);
  return lines.join("\n");
}

// Compact description of the spec for the LLM's edit prompt
export function describeSpec(spec) {
  const lines = [`title: ${spec.title}`, `places: ${JSON.stringify(spec.places.map(placeName))}`, "layers:"];
  for (const l of spec.layers) {
    lines.push(
      `- ${l.id}: "${l.label}" = ${l.conceptName}; color ${l.style.color}, width ${l.style.width}, ${l.style.dash ? "dashed" : "solid"}${l.style.labels ? ", labelled" : ""}${l.style.visible ? "" : ", hidden"}`
    );
  }
  return lines.join("\n");
}
