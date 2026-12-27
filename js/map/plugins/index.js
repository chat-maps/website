// Plugins: code in this repo that adds facts to a layer's features after
// the GOB query for the layer returns them (js/map/core/data.js fetchLayer). Timetable
// frequencies, ski run difficulties and base lifts are plugins. A plugin may
// also be a layer's source, supplying features that aren't in OpenStreetMap.
//
// A plugin is an object:
//   id            its name; its facts are kept in properties "_<id>.<field>"
//   name          what it is, for people
//   appliesTo(layer)          whether it adds facts to this layer
//   fields        what it adds, described once (below), or (ctx) => that
//   enrich(features, ctx)     adds the facts (ctx.least: only the layer's areas of that many m² or
//                 more are here, #1242); may return { stats, later }:
//                 later, a promise of more facts once the layer is drawn
//                 (Map of feature ref -> { field: value }), or an array of
//                 them, each added as it comes
//   busy          what enrich is doing, for the progress line, if it takes a
//                 while (it reads more of the map: "finding where lifts arrive")
//   credit(features)          [{ group, name, url? }] for the facts used
//   defaultStyle  style for a new layer of this kind (when no colour is said),
//                 or defaultStyle(layer) for one that depends on the layer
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
//   standInOf(props)  { name, ref?, near? } for a thing with no name: what
//                 to call it instead (a playground: the park it's in),
//                 labelled and listed in italics; ref, the thing that name is
//                 (its label is left out where that one is labelled already);
//                 near, a name from the streets nearby: listed last, not labelled
//   joinBy(props) pieces with one name are one thing only where this agrees
//                 (a run's difficulty: two runs may share a name)
//   features(ctx) the features of a layer whose source is this plugin, in
//                 ctx.bbox: GeoJSON features, each with properties "@type"
//                 (the plugin's id) and "@id" (unique in the plugin), and
//                 whole geometry (the area is kept after, as for OSM layers);
//                 ctx.area: the area's outline (js/shared/area.js), when known,
//                 for what's fitted to it (census dots: how many per dot)
//
//   dotsIn(text)  a layer of dots a message asks for ("renters and owners
//                 as dots"): { source, what }, or null (js/map/core/dots.js)
//   summary(features, ctx)    a line or two about the layer's features as
//                 drawn (in the area), for its panel: [{ text, why?,
//                 items? }]; items ([{ text, why? }]) make the line open
//                 to list them (a sheet's rows that couldn't be placed);
//                 help ("unmapped-rows") links to that entry of help.html;
//                 ctx: { layer, fields, colorBy (the field it's coloured by),
//                 filtered (how many in the area its filters left out) }
//   sourceChoices(layer)      a source plugin's options a person may change
//                 in the layer's panel: [{ key, label, choices: [{ value, label }] }]
//   emptyNote(layer)          what to say when a layer from it has nothing
//                 in the area ("census tracts cover only cities")
//   figures()     what a person may ask for from a source plugin's data, as
//                 chat words: [{ words: "median income", field }] (a field
//                 of its layers, to colour by); and figureLevels:
//                 [{ words: "census tract", source: { level: "ct" } }]: "by census tract"
//   defaultSource()           the source a figure's new layer gets: { level, year… }
//   sourceName(source)        a source as words, for a layer's label ("census tract"); "" where it goes without saying
//   resolveSource(source)     the source to use for one asked for, with a
//                 note when it differs ({ source, note }): a level not out yet
//   describe(source)          where a layer's features come from, for notes
//                 ("from a Google Sheet"); else its plugin and options
//   sourceIn(text)            the source a chat message gives, or null: a
//                 link to a Google Sheet ({ plugin, id, gid })
//   labelFor(source, { fetch })  a promise of a new layer's label (the
//                 sheet's title); rejects with what to tell the person
//
// A layer from a plugin has `source: { plugin, ...options }` (options are
// the plugin's: strings, numbers or booleans) and no tags. Only that plugin
// applies to it; after features, everything runs as for OSM layers.
//
// ctx: { bbox, layer, signal, osm(bbox or [bbox, ...], rules), addresses(bbox, numbers), heightAt(point, zoom), outlineOf(osm) }:
// osm queries the GOB with js/shared/rules.js rules (with { brief: tags } after them, for
// each thing's point and those tags alone: js/shared/brief.js); addresses, for features with
// any of those house numbers; outlineOf, a place's outline from the boundary
// file ("r123": a (Multi)Polygon or null); heightAt and outlineOf may be missing (tests).
//
// A field:
//   label         its row's name in popups, and its sort's
//   why           where it comes from (popup row tooltip)
//   popup         "top" (after the route row), "end", or false: not shown
//   format(v, props)          the popup value's HTML (else its class's text)
//   value(props)  read from the feature's own tags rather than kept by enrich
//   classes       [{ value, label, color?, widen?, text?, badge?, badgeWhy?, words? }]:
//                 a few values, for colours, legend, breakdowns, sorting
//                 (words: other phrases a message may name it by, for the chat's filters: "driving range")
//   missing       the class value for features without one
//   colorBy       the editor's checkbox to colour by it ("shade by frequency"); colorByWhy
//   colors        every colour it may use, for keeping new layers clear of them
//   order         "classes": draw the first class on top
//   ownColourWins a feature's own OSM colour tag, where valid, over its class's
//   sort          a sort by it in the layer's panel ("base lifts first")
//   breakdown     the panel says how many of each ("11 base · 22 mid-mountain"); breakdownWhy
//   counts        "majority": a thing in pieces takes its pieces' commonest
//                 value by length, the missing value counting only alone
//   fact          its value is the first fact under a thing's name in the
//                 layer's panel ("Pizza, Italian · 12 King St")
//   replacesFact  where it has a value, the panel's own fact it stands in
//                 for ("hours": open now says what the hours mean now)
//   replacesSize  where it has a value, the thing's size goes after it in
//                 its fact, not in the panel's size column (a ski area's
//                 area, so its runs, lifts and vertical have the room)
//
// A field with classes "fit" reads a tag's text with value(props); its
// classes aren't fixed: fitFields makes one for each of the `top` (8)
// commonest values drawn ("Italian", "Pizza"), then "other", then the
// missing value "none" ("no cuisine given").
//   multiple      the text is a ;-list ("pizza;italian"): a thing counts
//                 in each of its values' classes in breakdowns
//   top           how many values get a class of their own (8)
//   none          the missing class's label, where "no <label> given" reads
//                 badly ("nothing mapped inside")
//   filter        false: not offered by the editor's "show only" (words for
//                 a popup, "now": "open until 9 pm")
//   selfNamed     its classes' labels say what they are without the field's
//                 own ("open now", "closed now"): the editor's filter leaves
//                 the field's name out
//
// A number field (type: "number") has a number per feature, kept by enrich
// or read by value(props); null where there is none. Its classes aren't
// fixed: fitFields works them out from the values drawn, as ranges with
// about as many features in each (quantiles), plus "no data"; or, as the
// layer's style.bins says ({ method: "equal" }), ranges of the same width.
//   type          "number"
//   format(v, props)  the number as plain text, for popups and the legend's
//                 ranges ("$62k"); else rounded to 3 digits, then unit
//   unit          after the number when there's no format ("%", " km²")
//   sort          a sort by it in the layer's panel, biggest first ("most spaces")
//   total         the panel adds it up over everything drawn, named or not:
//                 the word after the sum ("spaces": "1,240 spaces · 85 of
//                 120 say how many")
//   fact          its number, formatted, is the first fact under a name
//   bins          how many ranges at most (5)
//   colors        colours from low to high (else NUMBER_COLORS)
//   units         { word: factor }: units the chat's filters may give its numbers in, each
//                 times factor in the field's own ("10,000 feet": metres; js/map/core/where.js)
//   says          other words that name it when said with a number ("higher than 3000")
//   bare          a comparison with no field named is of it ("peaks over 3000"), where
//                 it is the layer's only such field
//   heat          { label: "people per km²" }: a point layer may be drawn as a
//                 heatmap weighted by it (style.heat, js/map/core/heat.js);
//                 fitFields adds `top`, the density for the top colour

import transit from "./transit/index.js";
import { heatTop, pointOf } from "../core/heat.js";
import { humanize } from "../core/featureinfo.js";
import pistes from "./pistes/index.js";
import lifts from "./lifts/index.js";
import census from "./census/index.js";
import sheet from "./sheet/index.js";
import file from "./file/index.js";
import poi from "./poi/index.js";
import inside from "./inside/index.js";
import within from "./within/index.js";
import numbers from "./numbers/index.js";
import open from "./open/index.js";
import skiarea from "./skiarea/index.js";
import size from "./size/index.js";
import chain from "./chain/index.js";
import airport from "./airport/index.js";
import golf, { holes as golfHoles } from "./golf/index.js";
import tags from "./tags/index.js";
import { pause } from "../../shared/pause.js";

// (sheet before file: a Google Sheet's link is a sheet, not a file.)
// (tags last: any other plugin's field of a tag's name comes first, and wins: ownFieldsFirst.)
export const PLUGINS = [transit, pistes, lifts, census, poi, inside, within, numbers, open, chain, airport, golf, golfHoles, skiarea, size, sheet, file, tags];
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
/**
 * Whether a layer's plugins look things up as they add facts (an async enrich:
 * a lift's ways of arriving, a ski area's runs), so its features are ready to
 * draw before its facts are.
 */
export const looksUp = (layer) => pluginsFor(layer).some((p) => p.enrich?.constructor?.name === "AsyncFunction");

export const virtualKeys = (layer) => pluginsFor(layer).flatMap((p) => Object.keys(p.virtualTags || {}).filter((k) => k in (layer.tags || {})));

/** Where a plugin layer's features come from: "from the census plugin (level da, year 2021)". */
export function describeSource({ plugin, ...opts }) {
  const own = pluginById(plugin)?.describe?.({ plugin, ...opts });
  if (own) return own;
  const o = Object.entries(opts).map(([k, v]) => `${k} ${v}`).join(", ");
  return `from the ${plugin} plugin${o ? ` (${o})` : ""}`;
}

// ---- number fields ----

/** Colours for a number field's ranges, low to high (viridis). */
export const NUMBER_COLORS = ["#fde725", "#5ec962", "#21918c", "#3b528b", "#440154"];
/** The class of features a number field has no number for. */
export const NO_DATA = { value: "none", label: "no data", color: "#c8c8c8" };
const OTHER_COLOR = "#8b8b8b";
const isNumberField = (f) => f?.type === "number";
const DIGITS = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
const numberText = (f, v, props) => (f.format ? String(f.format(v, props)) : `${DIGITS.format(v)}${f.unit || ""}`);

/**
 * Ranges with about as many of the values in each: the top of each range,
 * low to high, at most `n`. Values tied across a cut stay in one range.
 */
export function quantileBreaks(values, n = 5) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  const tops = [];
  for (let i = 1; i <= n && v.length; i++) {
    const top = v[Math.ceil((i * v.length) / n) - 1];
    if (top !== tops.at(-1)) tops.push(top);
  }
  return tops;
}

/**
 * `n` ranges of the same width over the values: { start, tops }. A tidy
 * width (1, 2, 2.5 or 5 times a power of ten) if one makes exactly `n`
 * (0–20, 20–40, … for percentages in fives); else the values' span, rounded
 * out a little, split evenly (0–33.3, 33.3–66.7, 66.7–100). `exact` false
 * (no count asked for): the tidy width making the most ranges up to `n`.
 * `zero`: from 0 (percentages), whatever the lowest value, so the same
 * colour means the same share in any place.
 */
export function equalBreaks(values, n = 5, { exact = true, zero = false } = {}) {
  const v = values.filter(Number.isFinite);
  if (!v.length) return { start: 0, tops: [] };
  const lo = zero ? Math.min(0, ...v) : Math.min(...v), hi = Math.max(...v);
  if (lo === hi) return { start: lo, tops: [hi] };
  const fix = (x) => +x.toPrecision(12);
  const p = 10 ** Math.floor(Math.log10((hi - lo) / n));
  for (const step of [1, 2, 2.5, 5, 10, 20, 25, 50].map((m) => m * p)) {
    const start = Math.floor(lo / step) * step;
    const count = Math.max(1, Math.ceil((hi - start) / step - 1e-9));
    if (count === n || (!exact && count < n)) return { start: fix(start), tops: Array.from({ length: count }, (_, i) => fix(start + (i + 1) * step)) };
  }
  const q = 10 ** (Math.floor(Math.log10(hi - lo)) - 1);
  const start = Math.floor(lo / q) * q, end = Math.ceil(hi / q) * q;
  const step = (end - start) / n;
  return { start: fix(start), tops: Array.from({ length: n }, (_, i) => fix(start + (i + 1) * step)) };
}

/** How a layer's number fields are cut into ranges: its style.bins, checked. */
export const binsOf = (bins) => ({ method: bins?.method === "equal" ? "equal" : "quantile", count: Number.isInteger(bins?.count) && bins.count >= 2 && bins.count <= 10 ? bins.count : null });

// The colour for range i of n: the palette's own colours, for up to as many
// ranges as it has; for more, blends between them.
function rangeColor(colors, i, n) {
  if (n === 1) return colors.at(-1);
  if (n <= colors.length) return colors[Math.round((i * (colors.length - 1)) / (n - 1))];
  const t = (i * (colors.length - 1)) / (n - 1), k = Math.min(Math.floor(t), colors.length - 2), u = t - k;
  const rgb = (h) => [1, 3, 5].map((j) => parseInt(h.slice(j, j + 2), 16));
  const [a, b] = [rgb(colors[k]), rgb(colors[k + 1])];
  return "#" + a.map((x, j) => Math.round(x + (b[j] - x) * u).toString(16).padStart(2, "0")).join("");
}

// A number field's classes for these values: a range each ("62k–78k"), then "no data".
function numberClasses(f, values, bins) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  const { method, count } = binsOf(bins);
  const n = count || f.bins || 5;
  // (Equal steps: exactly as many ranges as asked for, else as many tidy ones as fit in the usual; percentages from 0.)
  const equal = method === "equal" ? equalBreaks(v, n, { exact: !!count, zero: f.unit === "%" }) : null;
  const breaks = equal ? equal.tops : quantileBreaks(v, n);
  const colors = f.colors || NUMBER_COLORS;
  const classes = breaks.map((top, i) => {
    // (Equal ranges are named for their ends; quantiles for the values in them.)
    const low = equal ? (i ? breaks[i - 1] : equal.start) : v.find((x) => i === 0 || x > breaks[i - 1]);
    const label = low === top ? numberText(f, top) : `${numberText(f, low)}–${numberText(f, top)}`;
    return { value: i, label, color: rangeColor(colors, i, breaks.length) };
  });
  return { classes: [...classes, NO_DATA], breaks, missing: NO_DATA.value };
}

// ---- fitted fields (classes: "fit") ----

const isFitField = (f) => !!f?.fit;
/** A field's values in a feature's text: a ;-list's items where the field says so. */
export const splitValues = (field, v) => (v === undefined || v === null || v === "" ? [] : field.multiple ? String(v).split(";").map((x) => x.trim()).filter(Boolean) : [String(v)]);

// A fitted field's classes for these texts: the commonest values, "other", then none.
function fitClasses(f, texts) {
  const n = new Map();
  for (const t of texts) for (const v of new Set(splitValues(f, t))) n.set(v, (n.get(v) || 0) + 1);
  const ranked = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
  const top = ranked.slice(0, f.top || 8);
  // (f.colors: a colour for each of the commonest, in turn, to colour by; "other" and none grey.
  // f.valueColors: some values' own ({ yes: green }), the others' turns skipping them.)
  const fixed = f.valueColors || {};
  const taken = new Set(top.map((v) => fixed[v.toLowerCase()]).filter(Boolean));
  const turns = (f.colors || []).filter((c) => !taken.has(c));
  let turn = 0;
  const tint = (v) => (!f.colors ? {} : { color: fixed[v.toLowerCase()] || turns[turn++ % turns.length] });
  const classes = top.map((v) => ({ value: v, label: humanize(v), ...tint(v) }));
  if (ranked.length > top.length) classes.push({ value: "other", label: "other", ...(f.colors ? { color: OTHER_COLOR } : {}) });
  classes.push({ value: "none", label: f.none || `no ${f.label} given`, ...(f.colors ? { color: NO_DATA.color } : {}) });
  return { classes, missing: "none" };
}

/**
 * The values a filter on `field` can pick (js/map/core/where.js), with how many
 * of the features (those in the area) have each: [{ value, label, count }].
 * A fitted field's every value, commonest first (not only its top ones),
 * then its missing one; other fields' classes, in order. Number fields: none.
 */
export function filterChoices(field, features = []) {
  if (!field || isNumberField(field)) return [];
  const inside = features.filter((f) => !f.properties?._outside);
  if (isFitField(field)) {
    const n = new Map();
    let none = 0;
    for (const f of inside) {
      const vs = new Set(splitValues(field, f.properties?.[field.prop]));
      if (!vs.size) none++;
      for (const v of vs) n.set(v, (n.get(v) || 0) + 1);
    }
    const out = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, label: humanize(value), count }));
    if (none) out.push({ value: "none", label: field.none || `no ${field.label} given`, count: none });
    return out;
  }
  const n = new Map();
  for (const f of inside) { const c = classOf(field, f.properties); if (c) n.set(c.value, (n.get(c.value) || 0) + 1); }
  return (field.classes || []).map((c) => ({ value: c.value, label: c.label, count: n.get(c.value) || 0 }));
}

/**
 * A fitted or multiple field's classes for a feature, in its classes' order:
 * each of its values that has a class, "other" for those that don't, or
 * the missing class. Other fields: their one class, if any.
 */
export function classesOf(field, props) {
  if (!isFitField(field)) { const c = classOf(field, props); return c ? [c] : []; }
  const vs = splitValues(field, props?.[field.prop]);
  const out = new Set(vs.map((v) => field.classes.find((c) => c.value === v) || field.classes.find((c) => c.value === "other")).filter(Boolean));
  if (!out.size) { const none = field.classes.find((c) => c.value === field.missing); if (none) out.add(none); }
  return field.classes.filter((c) => out.has(c));
}

/**
 * The fields, with number fields' and fitted fields' classes worked out
 * from these features (those drawn: in the area, not hidden). Other fields
 * are as they were. `bins`: the layer's style.bins (binsOf).
 */
export function fitFields(fields, features, bins) {
  if (!fields?.some((f) => isNumberField(f) || isFitField(f))) return fields;
  const drawn = features.filter((f) => !f.properties?._outside && !f.properties?._hidden);
  // A field a heatmap may be weighted by (heat: { label }): the density for its top colour, from the points drawn (js/map/core/heat.js).
  const top = (f) => {
    const pts = drawn.flatMap((x) => {
      const w = x.properties[f.prop];
      const cs = x.geometry?.type === "MultiPoint" ? x.geometry.coordinates : [pointOf(x)].filter(Boolean);
      return Number.isFinite(w) ? cs.map((c) => [c[0], c[1], w / cs.length]) : [];
    });
    return pts.length ? { top: heatTop(pts) } : {};
  };
  return fields.map((f) => (isNumberField(f) ? { ...f, ...numberClasses(f, drawn.map((x) => x.properties[f.prop]), bins), ...(f.heat ? top(f) : {}) }
    : isFitField(f) ? { ...f, ...fitClasses(f, drawn.map((x) => x.properties[f.prop])) } : f));
}

/** A number field's value as text for a popup ("no data" for none); null for other fields. */
export function numberShown(field, v, props) {
  if (!isNumberField(field)) return null;
  return Number.isFinite(v) ? numberText(field, v, props) : NO_DATA.label;
}

/** A plugin's fields, for an area: [{ key, prop, plugin, name, ...description }]. */
function fieldsOf(p, ctx = {}) {
  const fs = typeof p.fields === "function" ? p.fields(ctx) : p.fields;
  return Object.entries(fs || {}).map(([name, d]) => {
    // Fitted classes: none until fitFields sees what's drawn.
    const fit = d.classes === "fit";
    const classes = fit ? [] : typeof d.classes === "function" ? d.classes(ctx) : d.classes || null;
    // (d.prop: a field read straight from the features' properties, an OSM tag's: js/map/plugins/tags.)
    const f = { ...d, classes, ...(fit ? { fit, missing: "none" } : {}), key: `${p.id}.${name}`, prop: d.prop || prop(`${p.id}.${name}`), plugin: p.id, name };
    // A number field's value as text for popups: shown(v), "no data" for none.
    // (With the thing's tags where there's a thing, a popup's or a fact's; not for the legend's ranges.)
    if (isNumberField(f)) f.shown = (v, props) => numberShown(f, v, props);
    return f;
  });
}

// A tag's field (js/map/plugins/tags) left out where another plugin has one of its name or label (poi's cuisine, transit's operator).
function ownFieldsFirst(fields) {
  const own = new Set(fields.filter((f) => !f.tag).flatMap((f) => [f.name, String(f.label || "").toLowerCase()]));
  return fields.filter((f) => !f.tag || !(own.has(f.name) || own.has(f.label.toLowerCase())));
}

/** The fields the layer's plugins add, for the area `bbox` (with `features`: those they have, for fields that depend on them). */
export const fieldsFor = (layer, bbox, features) => ownFieldsFirst(pluginsFor(layer).flatMap((p) => fieldsOf(p, { bbox, layer, ...(features ? { features } : {}) })));

/** A field by key ("transit.freq") among resolved fields, or with any area's description. */
export function fieldByKey(key, fields) {
  if (fields) return fields.find((f) => f.key === key) || null;
  const [id] = String(key).split(".");
  const p = pluginById(id);
  return p ? fieldsOf(p, { name: String(key).slice(id.length + 1) }).find((f) => f.key === key) || null : null;
}

/**
 * The fields a layer can be coloured by: [{ key, colorBy (checkbox label), why }]. `fields`:
 * the layer's, resolved for its features; without them, a tag's field only if the layer uses it.
 */
export const colorables = (layer, fields) => (fields || fieldsFor(layer, null).filter((f) => !f.tag || f.key === layer.style?.colorBy)).filter((f) => f.colorBy && (f.classes || isNumberField(f)));

/** Every colour colouring by `key` may use. */
export function fieldPalette(key) {
  const f = fieldByKey(key);
  if (isNumberField(f)) return [...(f.colors || NUMBER_COLORS), NO_DATA.color];
  return f ? f.colors || (f.classes || []).map((c) => c.color).filter(Boolean) : [];
}

// The features drawn: in the area, not hidden.
const drawnOf = (fc) => (fc?.features || []).filter((f) => !f.properties?._outside && !f.properties?._hidden);

/** The lines a layer's plugins say about its features as drawn: [{ text, why? }]. */
export function summaryLines(layer, fc, fields = []) {
  const colorBy = layer.style?.colorBy ? fieldByKey(layer.style.colorBy, fields) : null;
  return pluginsFor(layer).flatMap((p) => p.summary?.(drawnOf(fc), { layer, fields, colorBy, filtered: fc?._filtered || 0 }) || []).filter((x) => x?.text);
}

/** The options of a layer's source that a person may change: [{ key, label, choices }], those with a choice. */
export const sourceChoices = (layer) => (sourcePlugin(layer)?.sourceChoices?.(layer) || []).filter((c) => c.choices?.length > 1);

/**
 * Chat words for plugins' figures, longest first: [{ plugin, words, field,
 * key ("census.hh_renter") }]; and for their levels: [{ plugin, words, source }].
 */
export const figurePhrases = () => PLUGINS.flatMap((p) => (p.figures?.() || []).map((f) => ({ ...f, plugin: p.id, key: `${p.id}.${f.field}` })))
  .sort((a, b) => b.words.split(" ").length - a.words.split(" ").length);
export const figureLevels = () => PLUGINS.flatMap((p) => (p.figureLevels || []).map((l) => ({ ...l, plugin: p.id })))
  .sort((a, b) => b.words.split(" ").length - a.words.split(" ").length);

/** The source for a new layer from a plugin, with what was asked: { source, note? }. */
/**
 * A layer's style when its source changes (another level): the style its
 * plugins give for a source like that, where it differs from the old one's
 * (census: shaded areas for tracts, a heatmap for blocks' points).
 */
export function restyleForSource(layer, oldSource) {
  const before = defaultStyleFor({ source: oldSource }), after = defaultStyleFor(layer);
  for (const [k, v] of Object.entries(after)) if (JSON.stringify(before[k]) !== JSON.stringify(v)) layer.style[k] = v;
}

/** A source as words ("census tract"), from its plugin's sourceName. */
export const sourceName = (source) => PLUGINS.find((x) => x.id === source?.plugin)?.sourceName?.(source) || "";

/** The layer source a chat message gives (a sheet's link), or null. */
/** A layer of dots a message asks for ("renters and owners as dots"): { source, what } from the first plugin to see one (dotsIn), or null. */
export const dotsIn = (text) => PLUGINS.map((p) => p.dotsIn?.(text)).find(Boolean) || null;
export const sourceIn = (text) => PLUGINS.map((p) => p.sourceIn?.(text)).find(Boolean) || null;

/** A promise of the label for a new layer from `source` (its plugin's labelFor), else of null. */
export const labelFor = async (source, o) => (await PLUGINS.find((x) => x.id === source?.plugin)?.labelFor?.(source, o)) || null;

export function sourceFor(plugin, asked = {}) {
  const p = PLUGINS.find((x) => x.id === plugin);
  const source = { plugin, ...(p?.defaultSource?.() || {}), ...asked };
  return p?.resolveSource?.(source) || { source };
}

/** What to say when a layer from a plugin has nothing in the area, or null. */
export const emptyNote = (layer) => sourcePlugin(layer)?.emptyNote?.(layer) || null;

/** Which way a layer's things go ("up", "down"), or null: either way. */
export const slopeOf = (layer) => pluginsFor(layer).map((p) => p.slope).find(Boolean) || null;

/** What to offer when the area cuts a layer's things: { kind, label, rules }, or null. */
export const placesFor = (layer) => pluginsFor(layer).map((p) => p.places).find(Boolean) || null;
/** A kind of place to offer, by its kind ("winter_sports"). */
export const placesOfKind = (kind) => PLUGINS.map((p) => p.places).find((x) => x?.kind === kind) || null;
// A rule and a layer's tags the same ({ landuse: "winter_sports" } and a
// layer of ski areas): the layer's things are places of that kind.
const sameTags = (rule, tags = {}) => {
  const ks = Object.keys(rule);
  return ks.length === Object.keys(tags).length && ks.every((k) => [].concat(tags[k]).length === 1 && [].concat(tags[k])[0] === rule[k]);
};
/** The kind of place a layer's things themselves are (a layer of ski areas), or null. */
export const placesLike = (layer) => PLUGINS.map((p) => p.places).find((x) => x?.rules?.some((r) => sameTags(r, layer?.tags))) || null;

/** The style a new layer gets from its plugins. */
export const defaultStyleFor = (layer) => Object.assign({}, ...pluginsFor(layer).map((p) => (typeof p.defaultStyle === "function" ? p.defaultStyle(layer) : p.defaultStyle) || {}));

// How long each plugin's enrich took (its name -> ms), since the last takeStepTimes:
// for the "until the map settled" line (js/main.js showElapsed).
let stepTimes = new Map();
export function takeStepTimes() {
  const t = stepTimes;
  stepTimes = new Map();
  return t;
}

const BIG_LAYER = 2000; // (features)

/**
 * Run the layer's plugins over its features: facts in place, then the
 * layer's virtual tags kept to. Returns the features kept, the fields
 * (resolved for the area), stats, and promises of later facts ([[ref, { prop: value }]] each).
 */
export async function enrichLayer(features, layer, ctx) {
  const ps = pluginsFor(layer);
  const stats = {};
  const later = [];
  // (Big layers: a turn for the page between plugins, and before what's drawn next, #959.)
  const breathe = async () => { if (features.length >= BIG_LAYER) { await pause(); ctx.signal?.throwIfAborted(); } };
  for (const p of ps) {
    await breathe();
    if (p.busy) ctx.onStep?.(p.busy);
    const t0 = performance.now();
    const r = (await p.enrich(features, { ...ctx, layer, set: setter(p.id) })) || {};
    stepTimes.set(p.name, (stepTimes.get(p.name) || 0) + performance.now() - t0);
    Object.assign(stats, r.stats || {});
    for (const l of [r.later || []].flat()) later.push(l.then((m) => [...m].map(([k, facts]) => [k, Object.fromEntries(Object.entries(facts).map(([name, v]) => [prop(`${p.id}.${name}`), v]))])));
  }
  for (const l of later) l.catch(() => {}); // (whoever adds them says if one fails)
  // Number and fitted fields read from the feature's own properties: kept like enrich's.
  for (const p of ps) for (const f of fieldsOf(p, { bbox: ctx.bbox, layer })) {
    if (!(isNumberField(f) || isFitField(f)) || !f.value) continue;
    for (const x of features) {
      const v = f.value(x.properties);
      if (isNumberField(f) ? Number.isFinite(v) : typeof v === "string" && v.trim()) x.properties[f.prop] = isNumberField(f) ? v : v.trim();
      else delete x.properties[f.prop];
    }
  }
  // Names, stand-ins and joins: kept as _name, _standin and _join (js/map/core/labels.js, js/map/core/joined.js).
  for (const p of ps) for (const f of features) {
    const n = p.nameOf?.(f.properties);
    if (typeof n === "string" && n.trim()) f.properties._name = n.trim();
    const j = p.joinBy?.(f.properties);
    if (j !== undefined && j !== null) f.properties._join = j;
  }
  standIns(features, layer);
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
  await breathe();
  return {
    features: kept,
    fields: fieldsFor(layer, ctx.bbox, kept),
    stats,
    later,
  };
}

/**
 * Stand-ins for unnamed things' names (standInOf), kept as _standin, with
 * _standinRef (what it's named after) and _standinNear (named by its
 * streets: listed last, not labelled). Again once later facts come.
 */
export function standIns(features, layer) {
  const ps = pluginsFor(layer).filter((p) => p.standInOf);
  if (!ps.length) return;
  for (const f of features) {
    const p = f.properties;
    delete p._standin; delete p._standinRef; delete p._standinNear;
    const si = ps.map((x) => x.standInOf(p)).find((x) => x?.name);
    if (si) Object.assign(p, { _standin: si.name, ...(si.ref ? { _standinRef: si.ref } : {}), ...(si.near ? { _standinNear: true } : {}) });
  }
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
  // A number: the range it's in (above the top one: the top one).
  if (isNumberField(field)) {
    if (!Number.isFinite(v)) return field.classes.find((c) => c.value === field.missing) || null;
    const i = field.breaks.findIndex((top) => v <= top);
    return field.classes[i < 0 ? field.breaks.length - 1 : i] || null;
  }
  // Fitted: its first value's class (js/map/core/layerbar.js counts each, classesOf).
  if (isFitField(field)) return classesOf(field, props)[0] || null;
  if (v === undefined) v = field.missing;
  return field.classes.find((c) => c.value === v) || null;
}

/**
 * How the layer's features are drawn when coloured by a field
 * (style.colorBy): _c (colour), _widen (line width ×) and _rank (draw
 * order), from each feature's class. Removed when it isn't coloured so.
 */
const pointCount = (f) => (f.geometry?.type === "MultiPoint" ? f.geometry.coordinates.length || 1 : 1);

export function applyStyleFields(fc, style, fields) {
  const field = style?.colorBy ? fieldByKey(style.colorBy, fields) : null;
  // A heatmap's weights (js/map/core/heat.js): the field's value, none for no data.
  const heat = style?.heat ? fieldByKey(style.heat, fields) : null;
  for (const f of fc?.features || []) {
    const p = f.properties;
    // (A MultiPoint's weight is split among its points: MapLibre adds each at the feature's weight.)
    if (heat) p._w = Number.isFinite(p[heat.prop]) ? p[heat.prop] / pointCount(f) : 0; else delete p._w;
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
