// Plugins: code in this repo that adds facts to a layer's features after
// the GOB query for the layer returns them (js/core/data.js fetchLayer). Timetable
// frequencies, ski run difficulties and base lifts are plugins. A plugin may
// also be a layer's source, supplying features that aren't in OpenStreetMap.
//
// A plugin is an object:
//   id            its name; its facts are kept in properties "_<id>.<field>"
//   name          what it is, for people
//   appliesTo(layer)          whether it adds facts to this layer
//   fields        what it adds, described once (below), or (ctx) => that
//   enrich(features, ctx)     adds the facts; may return { stats, later }:
//                 later, a promise of more facts once the layer is drawn
//                 (Map of feature ref -> { field: value })
//   credit(features)          [{ group, name, url? }] for the facts used
//   defaultStyle  style for a new layer of this kind (when no colour is said)
//   virtualTags   { key: field }: a layer tag compared with the field after
//                 enriching, not tested in the worker ("interval": "<=15")
//   slope         "up" or "down": its layers' things go one way, up or down
//                 hill, as OpenStreetMap draws them (lifts up, runs down):
//                 arrows along each way, elevation profiles drawn that way,
//                 and each thing's rise or drop in the layer's panel
//   places        { kind, label, rules }: what to offer when the area's
//                 outline cuts its things (ski areas: landuse=winter_sports),
//                 instead of neighbouring places
//   nameOf(props) a thing's name where OpenStreetMap may keep it elsewhere
//                 (a run's piste:name); its title and label
//   joinBy(props) pieces with one name are one thing only where this agrees
//                 (a run's difficulty: two runs may share a name)
//   features(ctx) the features of a layer whose source is this plugin, in
//                 ctx.bbox: GeoJSON features, each with properties "@type"
//                 (the plugin's id) and "@id" (unique in the plugin), and
//                 whole geometry (the area is kept after, as for OSM layers)
//
// A layer from a plugin has `source: { plugin, ...options }` (options are
// the plugin's: strings, numbers or booleans) and no tags. Only that plugin
// applies to it; after features, everything runs as for OSM layers.
//
// ctx: { bbox, layer, signal, osm(bbox, rules), heightAt(point, zoom) }:
// osm queries the GOB with js/core/rules.js rules; heightAt may be missing (tests).
//
// A field:
//   label         its row's name in popups, and its sort's
//   why           where it comes from (popup row tooltip)
//   popup         "top" (after the route row), "end", or false: not shown
//   format(v, props)          the popup value's HTML (else its class's text)
//   value(props)  read from the feature's own tags rather than kept by enrich
//   classes       [{ value, label, color?, widen?, text?, badge?, badgeWhy? }]:
//                 a few values, for colours, legend, breakdowns, sorting
//   missing       the class value for features without one
//   colorBy       the editor's checkbox to colour by it ("shade by frequency"); colorByWhy
//   colors        every colour it may use, for keeping new layers clear of them
//   order         "classes": draw the first class on top
//   ownColourWins a feature's own OSM colour tag, where valid, over its class's
//   sort          a sort by it in the layer's panel ("base lifts first")
//   breakdown     the panel says how many of each ("11 base · 22 mid-mountain"); breakdownWhy
//   counts        "majority": a thing in pieces takes its pieces' commonest
//                 value by length, the missing value counting only alone

import transit from "./transit/index.js";
import pistes from "./pistes/index.js";
import lifts from "./lifts/index.js";

export const PLUGINS = [transit, pistes, lifts];
const pluginById = (id) => PLUGINS.find((p) => p.id === id);

/** The property a field's facts are kept in: "_transit.freq". */
export const prop = (key) => `_${key}`;
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

export const pluginsFor = (layer) => (layer.source ? PLUGINS.filter((p) => p.id === layer.source.plugin) : PLUGINS.filter((p) => p.appliesTo(layer)));

/** The plugin that supplies a layer's features, or null for an OSM layer (or a source no plugin has). */
export const sourcePlugin = (layer) => {
  const p = layer?.source && pluginById(layer.source.plugin);
  return typeof p?.features === "function" ? p : null;
};

/** Tags of a layer that plugins test after enriching, not the worker. */
export const virtualKeys = (layer) => pluginsFor(layer).flatMap((p) => Object.keys(p.virtualTags || {}).filter((k) => k in (layer.tags || {})));

/** Where a plugin layer's features come from: "from the census plugin (level da, year 2021)". */
export function describeSource({ plugin, ...opts }) {
  const o = Object.entries(opts).map(([k, v]) => `${k} ${v}`).join(", ");
  return `from the ${plugin} plugin${o ? ` (${o})` : ""}`;
}

/** A plugin's fields, for an area: [{ key, prop, plugin, name, ...description }]. */
function fieldsOf(p, ctx = {}) {
  const fs = typeof p.fields === "function" ? p.fields(ctx) : p.fields;
  return Object.entries(fs || {}).map(([name, d]) => {
    const classes = typeof d.classes === "function" ? d.classes(ctx) : d.classes || null;
    return { ...d, classes, key: `${p.id}.${name}`, prop: prop(`${p.id}.${name}`), plugin: p.id, name };
  });
}

/** The fields the layer's plugins add, for the area `bbox`. */
export const fieldsFor = (layer, bbox) => pluginsFor(layer).flatMap((p) => fieldsOf(p, { bbox, layer }));

/** A field by key ("transit.freq") among resolved fields, or with any area's description. */
export function fieldByKey(key, fields) {
  if (fields) return fields.find((f) => f.key === key) || null;
  const [id] = String(key).split(".");
  const p = pluginById(id);
  return p ? fieldsOf(p).find((f) => f.key === key) || null : null;
}

/** The fields a layer can be coloured by: [{ key, colorBy (checkbox label), why }]. */
export const colorables = (layer) => fieldsFor(layer, null).filter((f) => f.colorBy && f.classes);

/** Every colour colouring by `key` may use. */
export function fieldPalette(key) {
  const f = fieldByKey(key);
  return f ? f.colors || (f.classes || []).map((c) => c.color).filter(Boolean) : [];
}

/** Which way a layer's things go ("up", "down"), or null: either way. */
export const slopeOf = (layer) => pluginsFor(layer).map((p) => p.slope).find(Boolean) || null;

/** What to offer when the area cuts a layer's things: { kind, label, rules }, or null. */
export const placesFor = (layer) => pluginsFor(layer).map((p) => p.places).find(Boolean) || null;
/** A kind of place to offer, by its kind ("winter_sports"). */
export const placesOfKind = (kind) => PLUGINS.map((p) => p.places).find((x) => x?.kind === kind) || null;

/** The style a new layer gets from its plugins. */
export const defaultStyleFor = (layer) => Object.assign({}, ...pluginsFor(layer).map((p) => p.defaultStyle || {}));

/**
 * Run the layer's plugins over its features: facts in place, then the
 * layer's virtual tags kept to. Returns the features kept, the fields
 * (resolved for the area), stats, and a promise of later facts (or null).
 */
export async function enrichLayer(features, layer, ctx) {
  const ps = pluginsFor(layer);
  const stats = {};
  const later = [];
  for (const p of ps) {
    const r = (await p.enrich(features, { ...ctx, layer, set: setter(p.id) })) || {};
    Object.assign(stats, r.stats || {});
    if (r.later) later.push(r.later.then((m) => [p.id, m]));
  }
  // Names and joins: kept as _name and _join (js/core/labels.js, js/core/joined.js).
  for (const p of ps) for (const f of features) {
    const n = p.nameOf?.(f.properties);
    if (typeof n === "string" && n.trim()) f.properties._name = n.trim();
    const j = p.joinBy?.(f.properties);
    if (j !== undefined && j !== null) f.properties._join = j;
  }
  let kept = features;
  for (const p of ps) {
    for (const [k, field] of Object.entries(p.virtualTags || {})) {
      const m = typeof layer.tags[k] === "string" && layer.tags[k].match(/^(<=|>=|<|>)(\d+(?:\.\d+)?)$/);
      if (!m) continue;
      const n = Number(m[2]);
      const cmp = { "<=": (a) => a <= n, ">=": (a) => a >= n, "<": (a) => a < n, ">": (a) => a > n }[m[1]];
      const key = prop(`${p.id}.${field}`);
      kept = kept.filter((f) => { const x = f.properties[key]; return Number.isFinite(x) && cmp(x); });
    }
  }
  return {
    features: kept,
    fields: ps.flatMap((p) => fieldsOf(p, { bbox: ctx.bbox, layer })),
    stats,
    later: later.length ? Promise.all(later).then((rs) => rs.flatMap(([id, m]) => [...m].map(([r, facts]) => [r, Object.fromEntries(Object.entries(facts).map(([k, v]) => [prop(`${id}.${k}`), v]))]))) : null,
  };
}

const setter = (id) => (f, name, value) => {
  if (value === undefined) delete f.properties[prop(`${id}.${name}`)];
  else f.properties[prop(`${id}.${name}`)] = value;
};

/** Put later facts ([[ref, { prop: value }]]) on the features they're for. Returns whether any changed. */
export function applyLater(fc, changes) {
  const by = new Map(changes);
  let changed = false;
  for (const f of fc?.features || []) {
    const c = by.get(ref(f));
    if (!c) continue;
    for (const [k, v] of Object.entries(c)) if (f.properties[k] !== v) { f.properties[k] = v; changed = true; }
  }
  return changed;
}

/** A feature's class for a field, or null. */
export function classOf(field, props) {
  if (!field?.classes) return null;
  let v = props?.[field.prop];
  if (v === undefined) v = field.missing;
  return field.classes.find((c) => c.value === v) || null;
}

/**
 * How the layer's features are drawn when coloured by a field
 * (style.colorBy): _c (colour), _widen (line width ×) and _rank (draw
 * order), from each feature's class. Removed when it isn't coloured so.
 */
export function applyStyleFields(fc, style, fields) {
  const field = style?.colorBy ? fieldByKey(style.colorBy, fields) : null;
  for (const f of fc?.features || []) {
    const p = f.properties;
    const c = field && classOf(field, p);
    const own = field?.ownColourWins && osmColour(p);
    if (own || c?.color) p._c = own || c.color; else delete p._c;
    if (c?.widen !== undefined && c.widen !== 1) p._widen = c.widen; else delete p._widen;
    if (c && field.order === "classes") p._rank = -field.classes.indexOf(c); else delete p._rank;
  }
}

// A valid OSM colour tag, as #rrggbb, or "".
function osmColour(p) {
  const c = typeof p.colour === "string" ? p.colour.trim().toLowerCase() : "";
  return /^#[0-9a-f]{6}$/.test(c) ? c : /^#[0-9a-f]{3}$/.test(c) ? "#" + [...c.slice(1)].map((x) => x + x).join("") : "";
}

/** Whether a layer's features are drawn in colours of their own: OSM's route colours, or a field's. */
export const ownColoured = (style) => !!(style?.routeColors || style?.colorBy);

/** The classes a field has among the drawn features, in its order: [{ ...class, n }]. */
export function classesPresent(fc, field) {
  if (!field?.classes) return [];
  const n = new Map();
  for (const f of fc?.features || []) {
    if (f.properties?._outside || f.properties?._hidden) continue;
    const c = classOf(field, f.properties);
    if (c) n.set(c, (n.get(c) || 0) + 1);
  }
  return field.classes.filter((c) => n.has(c)).map((c) => ({ ...c, n: n.get(c) }));
}

/** The credits for the facts drawn layers use: [{ group, names: [{ name, url }] }]. */
export function pluginCredits(layers) {
  const groups = new Map();
  for (const l of layers) {
    if (!l.style?.visible || !l.geojson) continue;
    for (const p of PLUGINS) {
      for (const c of p.credit?.(l.geojson.features) || []) {
        if (!groups.has(c.group)) groups.set(c.group, new Map());
        if (!groups.get(c.group).has(c.name)) groups.get(c.group).set(c.name, { name: c.name, url: c.url || null });
      }
    }
  }
  return [...groups].map(([group, m]) => ({ group, names: [...m.values()].sort((a, b) => a.name.localeCompare(b.name)) }));
}
