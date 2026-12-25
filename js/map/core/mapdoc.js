// The saved map: what a map is, written down to last. Your maps (js/map/core/mapstore.js)
// and, later, shared and stored maps use it, so a map saved today still
// opens after the app changes.
//
// The rules (see README, "Saved maps"):
// - The document holds what the map means, in OpenStreetMap's own terms
//   (tags, element ids, place relation ids) and its style; not the editor's
//   working state (the parser's alternatives, its "unsure" flags, which
//   layers "it" means), which a reload forgets. A layer also notes the
//   catalog concept it shows (`concept`, `about`): a hint; drawing it needs
//   only its tags. A layer from a plugin (js/map/plugins/: features) has its
//   `source` ({ plugin, ...options }) instead of tags.
// - Adding an optional field needs nothing: fromDoc ignores fields it doesn't
//   know and fills in defaults for missing ones.
// - Renaming a field or changing what it means: bump DOC_VERSION and add a
//   step to UPGRADES that turns the old version into the new one, and a
//   fixture of the old version under test/fixtures/maps/.
// - The data isn't saved: it is read again from OpenStreetMap, so an old map
//   shows today's data.

import { emptySpec, syncCounter } from "./spec.js";
import { fieldByKey, sourcePlugin, binsOf } from "../plugins/index.js";
import { isFilter } from "./where.js";

export const DOC_VERSION = 5;

// UPGRADES[n] turns a version-n document into version n + 1.
const UPGRADES = {
  // 2: colours from plugins' fields (js/map/plugins/): style.colorBy names the
  // field. Version 1's frequency shading and difficulty colours aren't carried
  // over (only the app's author had such maps): they open without them.
  1: (doc) => ({ ...doc, v: 2 }),
  // 3: layers from plugins, with `source` instead of tags. Nothing to change;
  // the bump is so that an older app says to reload instead of dropping them.
  2: (doc) => ({ ...doc, v: 3 }),
  // 4: capacity a row of the numbers plugin's (js/map/plugins/numbers): its field
  // capacity.capacity is numbers.capacity, in a colour and a filter.
  3: (doc) => ({ ...doc, v: 4, layers: Array.isArray(doc.layers) ? doc.layers.map(renamed({ "capacity.capacity": "numbers.capacity" })) : doc.layers }),
  // 5: size's area in km², not hectares (#1065): its filters' numbers a hundredth.
  4: (doc) => ({ ...doc, v: 5, layers: Array.isArray(doc.layers) ? doc.layers.map(scaled("size.area", 0.01)) : doc.layers }),
};
// A layer with a field's filter numbers times `by` (its unit changed).
const scaled = (key, by) => (l) => (!isObj(l) || !Array.isArray(l.where) ? l : {
  ...l, where: l.where.map((w) => (isObj(w) && w.field === key && Number.isFinite(w.value) ? { ...w, value: Math.round(w.value * by * 1e9) / 1e9 } : w)),
});
// A layer with its fields' keys renamed (style.colorBy, where's fields).
function renamed(keys) {
  const to = (k) => (typeof k === "string" && keys[k]) || k;
  return (l) => (!isObj(l) ? l : {
    ...l,
    ...(isObj(l.style) && "colorBy" in l.style ? { style: { ...l.style, colorBy: to(l.style.colorBy) } } : {}),
    ...(Array.isArray(l.where) ? { where: l.where.map((w) => (isObj(w) ? { ...w, field: to(w.field) } : w)) } : {}),
  });
}

const STYLE_DEFAULTS = { color: "#2563eb", width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: false, colorBy: "", arrows: false, outline: true };
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const num = (x, lo, hi) => (Number.isFinite(x) && x >= lo && x <= hi ? x : undefined);
const isBbox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);
// The rest of a big place (js/map/core/parts.js): its relation's id, and its
// parts' (at most a few hundred), whose outlines it's drawn without.
const isRest = (r) => /^r\d+$/.test(r?.of || "") && Array.isArray(r.minus) && r.minus.length > 0 && r.minus.length <= 500 && r.minus.every((x) => /^[rw]\d+$/.test(x));
// A city's downtown as a circle (js/map/core/downtown.js): the city's relation, the centre and radius.
const isCircle = (c) => /^r\d+$/.test(c?.of || "") && num(c.lon, -180, 180) !== undefined && num(c.lat, -90, 90) !== undefined && num(c.km, 0.1, 50) !== undefined;
const circleOf = (c) => (isCircle(c) ? { circle: { of: c.of, lon: c.lon, lat: c.lat, km: c.km } } : {});
const isTagValue = (v) => typeof v === "string" || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string"));
const isTags = (t) => isObj(t) && Object.keys(t).length > 0 && Object.values(t).every(isTagValue);
// A plugin source this app can read: { plugin, ...options of strings, numbers or booleans }.
const isSource = (s) => isObj(s) && typeof s.plugin === "string" && !!sourcePlugin({ source: s })
  && Object.values(s).every((v) => typeof v === "string" || typeof v === "boolean" || Number.isFinite(v));

/**
 * The document for a map spec.
 * @returns {{v: number, title?: string, places: (string|object)[], bbox?: number[], layers: object[], pins?: object[]}}
 */
export function toDoc(spec) {
  const doc = {
    v: DOC_VERSION,
    // Only a title the user set; otherwise it follows the layers.
    title: spec.titleSet ? spec.title : undefined,
    // Places as the place index has them (the context tells "Victoria, BC"
    // from Victoria, Australia when they're looked up again).
    places: (spec.places || []).map((p) => (typeof p === "string" ? p : { osm: p.osm, name: p.name, context: p.context, bbox: p.bbox, ...(isRest(p.rest) ? { rest: { of: p.rest.of, minus: [...p.rest.minus] } } : {}), ...circleOf(p.circle) })),
    bbox: spec.bbox || undefined,
    layers: spec.layers.map((l) => ({
      id: l.id,
      label: l.label,
      ...(l.source ? { source: l.source } : { tags: l.tags, also: l.also?.length ? l.also : undefined, not: l.not?.length ? l.not : undefined, types: l.types }),
      // Only what differs from the defaults (kept short for share links).
      style: Object.fromEntries(Object.entries(l.style || {}).filter(([k, v]) => (k in STYLE_DEFAULTS && STYLE_DEFAULTS[k] !== v) || k === "labelSize" || ((k === "onRoutes" || k === "shade" || k === "dots") && v === true) || (k === "heat" && v) || (k === "bins" && isObj(v)))),
      exclude: l.exclude?.length ? l.exclude.map((e) => ({ ref: e.ref, name: e.name })) : undefined,
      // Show only what passes these (js/map/core/where.js).
      where: l.where?.length ? l.where.map(({ field, op, value }) => (value === undefined ? { field, op } : { field, op, value })) : undefined,
      // Hints, for the editor: what it was made from. Not needed to draw it.
      concept: l.conceptId || undefined,
      about: l.conceptName || undefined,
    })),
    // Places marked by hand (js/map/core/pins.js), in order: their numbers.
    // Hillshading, only when chosen (else it follows the area: js/map/core/relief.js).
    hillshade: typeof spec.hillshade === "boolean" ? spec.hillshade : undefined,
    pins: spec.pins?.length ? spec.pins.map((p) => ({ lng: p.lng, lat: p.lat, label: p.label || undefined, note: p.note || undefined })) : undefined,
  };
  return JSON.parse(JSON.stringify(doc)); // drops the undefineds
}

/**
 * A map spec from a document of any version. Unknown fields are ignored, missing or
 * broken ones get defaults, and layers that can't be drawn are left out.
 * @param {object} input  a document
 * @throws {Error} for a document from a newer version of the app
 */
export function fromDoc(input) {
  let doc = isObj(input) ? input : {};
  if (!Number.isInteger(doc.v) || doc.v < 1) throw new Error("not a saved map");
  if (doc.v > DOC_VERSION) throw new Error(`this map was saved by a newer version of the app (format ${doc.v}; this one reads up to ${DOC_VERSION}): reload the page`);
  while (doc.v < DOC_VERSION) doc = UPGRADES[doc.v](doc);

  const spec = emptySpec();
  if (typeof doc.title === "string" && doc.title.trim()) {
    spec.title = doc.title;
    spec.titleSet = true;
  }
  spec.places = (Array.isArray(doc.places) ? doc.places : [])
    .filter((p) => (typeof p === "string" && p.trim()) || (isObj(p) && typeof p.name === "string"))
    .map((p) => (typeof p === "string" ? p : { osm: p.osm, name: p.name, kind: p.kind, context: p.context, bbox: isBbox(p.bbox) ? p.bbox : undefined, ...(isRest(p.rest) ? { rest: { of: p.rest.of, minus: [...p.rest.minus] } } : {}), ...circleOf(p.circle) }))
    .map((p) => (typeof p === "string" ? p : JSON.parse(JSON.stringify(p))));
  spec.bbox = isBbox(doc.bbox) ? doc.bbox : null;
  if (typeof doc.hillshade === "boolean") spec.hillshade = doc.hillshade;

  const ids = new Set();
  for (const l of Array.isArray(doc.layers) ? doc.layers : []) {
    // Tags, or a plugin's source; a layer from a plugin this app doesn't have is left out.
    const source = isObj(l) && !isTags(l.tags) && isSource(l.source) ? { ...l.source } : null;
    if (!isObj(l) || (!source && !isTags(l.tags))) continue;
    let id = typeof l.id === "string" && /^L\d+$/.test(l.id) && !ids.has(l.id) ? l.id : null;
    if (!id) for (let n = 1; !id; n++) if (!ids.has(`L${n}`) && !doc.layers.some((x) => x?.id === `L${n}`)) id = `L${n}`;
    ids.add(id);
    const s = isObj(l.style) ? l.style : {};
    const style = { ...STYLE_DEFAULTS };
    if (typeof s.color === "string" && /^#[0-9a-f]{6}$/i.test(s.color)) style.color = s.color;
    style.width = num(s.width, 0.5, 12) ?? style.width;
    for (const k of ["dash", "fill", "labels", "visible", "routeColors", "onRoutes", "arrows", "outline", "shade", "dots"]) if (typeof s[k] === "boolean") style[k] = s[k];
    // A field a plugin colours by (js/map/plugins/), if it's one this app has.
    // (A source plugin's fields may come with its data, js/map/plugins/census/: kept if they're its.)
    if (typeof s.colorBy === "string" && (fieldByKey(s.colorBy)?.colorBy || (source && s.colorBy.startsWith(`${source.plugin}.`)))) style.colorBy = s.colorBy;
    if (style.routeColors && style.colorBy) style.routeColors = false; // can't be both
    // A field the layer is a heatmap of (js/map/core/heat.js), on the same terms.
    if (typeof s.heat === "string" && (fieldByKey(s.heat)?.heat || (source && s.heat.startsWith(`${source.plugin}.`)))) style.heat = s.heat;
    // How its number fields are cut into ranges (js/map/plugins/index.js binsOf): saved only when not the usual.
    const bins = isObj(s.bins) ? binsOf(s.bins) : null;
    if (bins && (bins.method !== "quantile" || bins.count)) style.bins = { method: bins.method, ...(bins.count ? { count: bins.count } : {}) };
    const size = num(s.labelSize, 8, 32);
    if (size) style.labelSize = size;
    const label = typeof l.label === "string" && l.label.trim() ? l.label : typeof l.about === "string" ? l.about : "Layer";
    const layer = {
      id,
      label,
      conceptId: typeof l.concept === "string" ? l.concept : null,
      conceptName: typeof l.about === "string" ? l.about : label,
      candidates: typeof l.concept === "string" ? [l.concept] : [],
      tags: source ? {} : l.tags,
      ...(source ? { source } : {}),
      types: !source && l.types === "rel" ? "rel" : "nwr",
      guess: "",
      style,
    };
    // Features left out: OSM elements, or a plugin layer's own ("testsource/A1").
    const isRef = (r) => typeof r === "string" && (source ? r.startsWith(`${source.plugin}/`) && r.length > source.plugin.length + 1 : /^(node|way|relation)\/\d+$/.test(r));
    const exclude = (Array.isArray(l.exclude) ? l.exclude : []).filter((e) => isObj(e) && isRef(e.ref));
    // Patterns whose features are left out: [{key: value(s), or null for absent}].
    const pattern = (p) => {
      if (!isObj(p)) return null;
      const out = {};
      for (const [k, v] of Object.entries(p)) {
        if (v === null) out[k] = null;
        else if (typeof v === "string") out[k] = v;
        else if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) out[k] = v;
        else return null; // a broken pattern would leave out too much
      }
      return Object.keys(out).length ? out : null;
    };
    const not = source ? [] : (Array.isArray(l.not) ? l.not : []).map(pattern).filter(Boolean);
    if (not.length) layer.not = not;
    // Other tag patterns it takes in too (groceries: markets): well-formed ones only.
    const also = source ? [] : (Array.isArray(l.also) ? l.also : []).filter(isTags);
    if (also.length) layer.also = also;
    if (exclude.length) layer.exclude = exclude.map((e) => ({ ref: e.ref, name: typeof e.name === "string" ? e.name : e.ref }));
    // Filters (js/map/core/where.js): well-formed ones only; a broken one could hide everything.
    const where = (Array.isArray(l.where) ? l.where : []).filter(isFilter).map(({ field, op, value }) => (value === undefined || op === "blank" || op === "set" ? { field, op } : { field, op, value: Array.isArray(value) ? [...value] : value }));
    if (where.length) layer.where = where;
    spec.layers.push(layer);
  }
  spec.pins = (Array.isArray(doc.pins) ? doc.pins : [])
    .filter((p) => isObj(p) && num(p.lng, -180, 180) !== undefined && num(p.lat, -90, 90) !== undefined)
    .map((p) => ({ lng: p.lng, lat: p.lat, label: typeof p.label === "string" ? p.label : "", note: typeof p.note === "string" ? p.note : "" }));
  if (!spec.titleSet) spec.title = spec.layers.map((l) => l.label).join(", ") || spec.title;
  syncCounter(spec);
  return spec;
}
