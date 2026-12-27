// A layer's panel (right of the map, like the pins): what's on it, in sum
// (how many, how long, by difficulty or frequency), and a row per thing,
// to find one and see it on the map. A thing is what hover treats as one:
// a run in pieces is one row (js/map/core/joined.js), a bus route's two directions
// are one row. Unnamed things are counted, not listed (a layer of benches).

import { labelText, standInText, backdropAreas, ownColor, polygonLabelPoint } from "./labels.js";
import { titleOf, summarize } from "./featureinfo.js";
import { fieldByKey, classOf, classesOf, splitValues } from "../plugins/index.js";
import { humanize } from "./featureinfo.js";
import { formatArea } from "../../shared/measure.js";
import { inArea } from "../../shared/area.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
const isLine = (f) => /LineString/.test(f.geometry?.type || "");
const isArea = (f) => /Polygon/.test(f.geometry?.type || "");
const groupsOf = (f) => (f.properties._joined || "").trim().split(" ").filter(Boolean);
const stripTags = (html) => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

// The facts worth a line under a row's name, the first two it has: plugins'
// fields marked `fact` (a restaurant's cuisine) first, then these.
const FACTS = ["route", "every", "branch", "artist", "where", "address", "hours", "website", "phone", "capacity", "duration", "operator"];
// A field's value as a fact: a ;-list's items in words ("Pizza, Italian").
const factOf = (f, p) => {
  const v = f.value ? f.value(p) : p[f.prop];
  if (f.type === "number") return Number.isFinite(v) ? f.shown(v, p) : "";
  return f.fit ? splitValues(f, v).map(humanize).join(", ") : v === undefined || v === null ? "" : String(v);
};
// Whether a thing's value(s) for a field include this class value.
const has = (v, want) => (Array.isArray(v) ? v.includes(want) : v === want);

/**
 * How many things these features are, as the list counts them: pieces of a
 * line joined up (js/map/core/joined.js _joined) are one, and so are the parts of
 * a way cut at the area's outline. (A stretch two joined things share counts
 * in neither on its own.)
 */
export function thingCount(features = []) {
  const keys = new Set();
  for (const f of features) {
    if (!f?.properties) continue;
    const gs = groupsOf(f);
    if (gs.length) for (const g of gs) keys.add(`j ${g}`);
    else keys.add(ref(f));
  }
  return keys.size;
}

/**
 * What a layer holds, for its panel.
 * @param {GeoJSON.FeatureCollection} fc  the layer's data, as drawn
 * @param {object} style  the layer's style (colorBy, routeColors)
 * @param {{ catalog?: object, fields?: object[] }} opts  fields: the facts its plugins add (js/map/plugins/)
 * @returns {{ items: { key, name, values, badges, bar, noSize, color, category, length, area, facts, features }[],
 *   unnamed: number, length: number, area: number,
 *   categories: { id, label, color, n, length }[], breakdowns: { key, label, why, counts: { label, n }[] }[] }}
 *   categories: the things by the field the layer is coloured by; breakdowns:
 *   by the other fields that say how many of each.
 */
export function layerSummary(fc, style = {}, { catalog, fields = [] } = {}) {
  // Dots (js/map/core/dots.js): only how many of each group. Each of tens of
  // thousands of dots summed up as a thing (its kind, its facts) took seconds.
  if (style.dots) return dotsSummary(fc, fieldByKey(style.colorBy, fields));
  const backdrop = backdropAreas(fc);
  const feats = (fc?.features || []).filter((f) => f.geometry && !(backdrop && isArea(f)));
  const colorField = style.colorBy ? fieldByKey(style.colorBy, fields) : null;
  const classFields = fields.filter((f) => f.classes);
  const groups = new Map(); // key -> features
  const add = (k, f) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); };
  for (const f of feats) {
    const gs = groupsOf(f);
    if (gs.length) for (const g of gs) add(g, f);
    else add(ref(f), f); // a way cut at the area's outline: its parts, together
  }
  const pointsIn = gatherPoints(groups);
  const items = [];
  let unnamed = 0;
  for (const [key, fs] of groups) {
    if (pointsIn.taken.has(key)) continue;
    // (Or a stand-in for its name: a playground's park, js/map/plugins/within.)
    const named = fs.find((f) => labelText(f.properties)) || fs.find((f) => standInText(f.properties));
    if (!named) { unnamed++; continue; }
    const standIn = !labelText(named.properties);
    // One feature to stand for it: a named piece in this group only (its
    // popup's facts, its heights), else any named one.
    const rep = standIn ? named : fs.find((f) => labelText(f.properties) && groupsOf(f).length <= 1 && f.properties["@type"] !== "relation") || named;
    const p = rep.properties;
    const whole = fs.map((f) => f.properties._wholeLength).find(Boolean);
    const length = whole || sumBy(uniqueWays(fs), (f) => f.properties._length || 0);
    const area = sumBy(uniqueWays(fs.filter(isArea)), (f) => f.properties._area || 0);
    const rows = summarize(p, { catalog, fields }).rows;
    // A plugin's fact may stand in for one of these (open now for the hours), where it has one.
    const own = fields.filter((f) => f.fact).map((f) => [f, factOf(f, p)]);
    const replaced = new Set(own.filter(([f, v]) => v && f.replacesFact).map(([f]) => f.replacesFact));
    // One may take in its size too (a ski area's km², after its runs and lifts), in place of the size column.
    const sized = own.find(([f, v]) => v && f.replacesSize);
    if (sized && area) sized[1] = `${sized[1]} · ${formatArea(area)}`;
    const facts = [...new Set([...own.map(([, v]) => v), ...FACTS.filter((l) => !replaced.has(l)).map((l) => rows.find((r) => r[0] === l)).filter(Boolean).map((r) => stripTags(r[1]))])].filter((x) => x && x !== "no data").slice(0, 2);
    const category = categoryOf(fs, colorField);
    // Each field's value for it: its representative's, else any piece's.
    const values = {};
    // A number field's number (for sorting by it: js/map/plugins/index.js), not its range.
    for (const f of fields.filter((f) => f.type === "number")) {
      const v = (fs.find((x) => Number.isFinite(x.properties[f.prop])) || rep).properties[f.prop];
      if (Number.isFinite(v)) values[f.key] = v;
    }
    for (const f of classFields) {
      if (f.type === "number") continue;
      const props = (fs.find((x) => x.properties[f.prop] !== undefined) || rep).properties;
      // A fitted field (js/map/plugins/index.js): its values as tagged, all of a ;-list's.
      if (f.fit) { values[f.key] = splitValues(f, props[f.prop]); continue; }
      if (f.multiple) { values[f.key] = classesOf(f, props).map((c) => c.value); continue; }
      const c = f.counts === "majority" ? majority(fs, f) : classOf(f, props);
      if (c) values[f.key] = c.value;
    }
    // A plugin's bar of shares (a ski area's runs by colour): [{ label, color, n }].
    const barField = fields.find((f) => f.bar && Array.isArray(p[f.prop]));
    const bar = barField ? p[barField.prop] : null;
    const badges = classFields.flatMap((f) => f.classes.filter((c) => c.badge && has(values[f.key], c.value))).map((c) => ({ label: c.label, why: c.badgeWhy || c.label }));
    // Points of the same name inside it (a park's entrances, mapped as the park too).
    const points = pointsIn.get(key) || [];
    const withPoints = points.length ? [`area + ${points.length.toLocaleString("en")} point${points.length === 1 ? "" : "s"}`, ...facts].slice(0, 2) : facts;
    const title = standIn ? standInText(p) : titleOf(p) || labelText(p);
    // (By its name, not a code before it: an airport's, #1314.)
    const sortAs = !standIn && labelText(p) && title !== labelText(p) && title.endsWith(labelText(p)) ? labelText(p) : null;
    items.push({ key, name: title, ...(sortAs ? { sortAs } : {}), ...(standIn ? { standIn: true } : {}), ...(standIn && p._standinNear ? { near: true } : {}), rep, values, badges, bar, noSize: Boolean(sized), color: category?.color || fs.map((f) => ownColor(f.properties)).find(Boolean) || null, category, length, area, facts: withPoints, features: points.length ? [...fs, ...points] : fs, ...(points.length ? { points: points.length } : {}) });
  }
  const merged = mergeRoutes(items);
  const categories = [];
  for (const it of merged) {
    if (!it.category) continue;
    let c = categories.find((c) => c.id === it.category.id);
    if (!c) categories.push((c = { ...it.category, n: 0, length: 0 }));
    c.n++;
    c.length += it.length;
  }
  const order = colorField ? colorField.classes.map((c) => c.value) : [];
  categories.sort((a, b) => rank(order, a.id) - rank(order, b.id));
  // How many of each, for fields that say so (base lifts: js/map/plugins/lifts/index.js).
  const breakdowns = classFields.filter((f) => f.breakdown && f !== colorField).map((f) => {
    const counts = f.fit ? fitCounts(f, merged) : f.classes.map((c) => ({ label: c.label, n: merged.filter((i) => has(i.values[f.key], c.value)).length, ...(c.value === f.missing && f.missing !== undefined ? { missing: true } : {}) }));
    return { key: f.key, label: f.label, why: f.breakdownWhy || f.why || "", counts };
  }).map((b) => ({ ...b, counts: b.counts.filter((c) => c.n) })).filter((b) => b.counts.some((c) => !c.missing)); // (none say: nothing to break down)
  return { items: merged, unnamed, length: sumBy(merged, (i) => i.length), area: sumBy(merged, (i) => i.area), categories, breakdowns, totals: totalsOf(fields, feats) };
}

// Number fields' totals, for fields that say so (total: "spaces"): over
// everything drawn, named or not (most bike racks have no name), each thing
// once: "1,240 spaces · 85 of 120 say how many".
function totalsOf(fields, feats) {
  const drawn = uniqueWays(feats.filter((f) => !f.properties._outside && !f.properties._hidden));
  return fields.filter((f) => f.type === "number" && f.total).map((f) => {
    const vs = drawn.map((x) => x.properties[f.prop]).filter(Number.isFinite);
    if (!vs.length) return null;
    const sum = vs.reduce((a, b) => a + b, 0);
    const text = `${Math.round(sum).toLocaleString("en")} ${f.total}${vs.length < drawn.length ? ` · ${vs.length.toLocaleString("en")} of ${drawn.length.toLocaleString("en")} say how many` : ""}`;
    return { key: f.key, text, why: `the ${f.why || f.label} of each, added up; those that don't say aren't counted` };
  }).filter(Boolean);
}

const sumBy = (xs, fn) => xs.reduce((m, x) => m + fn(x), 0);

// A fitted field's breakdown over the things listed (not every feature drawn:
// most pitches have no name, and their sports aren't the named ones'): its
// commonest values, then "other" and none. A thing counts in each of its values.
function fitCounts(f, items) {
  const n = new Map();
  for (const i of items) for (const v of new Set(i.values[f.key] || [])) n.set(v, (n.get(v) || 0) + 1);
  const ranked = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = ranked.slice(0, f.top || 8);
  const shown = new Set(top.map(([v]) => v));
  const other = items.filter((i) => (i.values[f.key] || []).some((v) => !shown.has(v))).length;
  const none = items.filter((i) => !(i.values[f.key] || []).length).length;
  return [...top.map(([v, c]) => ({ label: humanize(v), n: c })),
    ...(other ? [{ label: "other", n: other }] : []),
    ...(none ? [{ label: f.none || `no ${f.label} given`, n: none, missing: true }] : [])];
}

const rank = (order, id) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
// A way's parts (cut at the area's outline) carry its whole length: once each.
// A point with the same name as an area of the layer, inside it, is listed in
// the area's row, not a row of its own: Algonquin Park's relation and the 7
// nodes also tagged as the park are one thing in the list (issue #355). Only
// the list: each is still drawn, counted and exported. Returns the area
// groups' points (key -> features), and the points' groups taken.
function gatherPoints(groups) {
  const out = new Map();
  out.taken = new Set();
  const areasByName = new Map(); // name -> [[key, geometries]]
  for (const [key, fs] of groups) {
    const shapes = fs.filter((f) => /Polygon/.test(f.geometry.type)).map((f) => f.geometry);
    if (!shapes.length) continue;
    for (const n of new Set(fs.map((f) => labelText(f.properties)).filter(Boolean))) {
      if (!areasByName.has(n)) areasByName.set(n, []);
      areasByName.get(n).push([key, shapes]);
    }
  }
  if (!areasByName.size) return out;
  for (const [key, fs] of groups) {
    if (!fs.every((f) => f.geometry.type === "Point")) continue;
    const n = labelText(fs[0].properties);
    const home = n && fs.every((f) => labelText(f.properties) === n) && (areasByName.get(n) || []).find(([k, shapes]) => k !== key && fs.every((f) => inArea(f.geometry.coordinates, shapes)));
    if (!home) continue;
    if (!out.has(home[0])) out.set(home[0], []);
    out.get(home[0]).push(...fs);
    out.taken.add(key);
  }
  return out;
}

function uniqueWays(fs) {
  const seen = new Map();
  for (const f of fs) if (!seen.has(ref(f))) seen.set(ref(f), f);
  return [...seen.values()];
}

// The class of the field the layer is coloured by, for a thing in pieces:
// by majority where the field says so (a ski run: the difficulty most of
// it has), else its first piece that has one. Otherwise none.
function categoryOf(fs, field) {
  if (!field) return null;
  const c = field.counts === "majority" ? majority(fs, field) : fs.map((f) => (f.properties[field.prop] !== undefined ? classOf(field, f.properties) : null)).find(Boolean);
  return c ? { id: c.value, label: c.label, color: c.color } : null;
}

// The class most of a thing's length has; the missing value only if all of it is.
function majority(fs, field) {
  const by = new Map();
  for (const f of uniqueWays(fs)) {
    const c = classOf(field, f.properties);
    if (c) by.set(c, (by.get(c) || 0) + (f.properties._length || 1));
  }
  const ranked = [...by].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  return ranked.find((c) => c.value !== field.missing) || ranked[0] || null;
}

// A route relation per direction ("7 · King" both ways): one row.
function mergeRoutes(items) {
  const out = [];
  const byName = new Map();
  for (const it of items) {
    const route = it.features.every((f) => f.properties.type === "route");
    const k = route && `${it.name}\u0000${it.color || ""}\u0000${it.category?.id || ""}`;
    const had = k && byName.get(k);
    if (had) {
      had.features.push(...it.features);
      had.length = Math.max(had.length, it.length);
      continue;
    }
    if (k) byName.set(k, it);
    out.push(it);
  }
  return out;
}

// Sorted by name, a leading article doesn't count: "La Combe" under C,
// "L'Écureuil" under E, "The Commons" under C.
export const sortName = (s) => String(s).replace(/^(?:(?:the|an?|la|le|les|des)\s+|l['’]\s*)(?=\S)/i, "");

const BY_NAME = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const PLAIN = new Intl.Collator();

/**
 * The items sorted: "name", "size" (longest or largest), "height" (by
 * `heightOf`, biggest first), "pin" (by `nearOf`, metres to the nearest
 * pin, nearest first: js/map/core/distance.js), "category", or "field:<key>" (by a field's
 * classes in order, from `fields`, then by `lowOf`, lowest first: a lift's
 * bottom station; a number field: biggest first, those without one last).
 */
/**
 * The sizes a layer's list can be sorted by: [key, label] for sortItems,
 * what most of its things are first ("largest" for parks, though a few are
 * lines), and the other too when a fifth or more are that.
 */
export function sizeSorts(items) {
  const lines = items.filter((i) => i.length).length;
  const areas = items.filter((i) => !i.length && i.area).length;
  const l = ["length", "longest"], a = ["area", "largest"];
  const [major, minor, nMinor] = lines > areas ? [l, a, areas] : [a, l, lines];
  if (!lines && !areas) return [];
  return nMinor && nMinor * 5 >= lines + areas ? [major, minor] : [major];
}

// Its popularity: the most of its features' "@pop", the build's (QRank's, of its wikidata: #869), null none.
export const popOf = (item) => {
  let most = null;
  for (const f of item.features || []) { const v = Number(f.properties?.["@pop"]); if (v > 0 && !(v <= most)) most = v; }
  return most;
};

// "best known" (#1313): where enough have a popularity for the order to mean something; things with
// no wikidata have none, as most cafés and shops: not for them. { sorts, leads }: leads, where 40%
// have one (towns, castles, airports), it's the one to sort by first.
export function popSorts(items) {
  const known = items.reduce((n, i) => n + (popOf(i) !== null ? 1 : 0), 0);
  const offered = known >= 5 && known * 5 >= items.length;
  return { sorts: offered ? [["pop", "best known"]] : [], leads: offered && known * 5 >= items.length * 2 };
}

export function sortItems(items, by, { heightOf = () => null, lowOf = () => null, nearOf = () => null, categories = [], fields = [] } = {}) {
  // (As localeCompare, by collators made once and each name's sort name worked out once: issue #174.)
  const sortNames = new Map();
  const sn = (x) => { let v = sortNames.get(x); if (v === undefined) sortNames.set(x, (v = sortName(x))); return v; };
  const name = (a, b) => BY_NAME.compare(sn(a.sortAs ?? a.name), sn(b.sortAs ?? b.name)) || PLAIN.compare(a.name, b.name);
  const size = (i) => i.length || i.area || 0;
  const pops = new Map();
  const pop = (i) => { let v = pops.get(i); if (v === undefined) pops.set(i, (v = popOf(i) ?? -1)); return v; };
  const cmp = {
    name,
    size: (a, b) => size(b) - size(a) || name(a, b),
    // Longest or largest first, then the others by their own size.
    length: (a, b) => Boolean(b.length) - Boolean(a.length) || size(b) - size(a) || name(a, b),
    area: (a, b) => Boolean(!b.length && b.area) - Boolean(!a.length && a.area) || size(b) - size(a) || name(a, b),
    // Best known first, then the ones with none by name.
    pop: (a, b) => pop(b) - pop(a) || name(a, b),
    height: (a, b) => (heightOf(b) ?? -1) - (heightOf(a) ?? -1) || name(a, b),
    pin: (a, b) => (nearOf(a) ?? Infinity) - (nearOf(b) ?? Infinity) || name(a, b),
    category: (a, b) => rank(categories.map((c) => c.id), a.category?.id) - rank(categories.map((c) => c.id), b.category?.id) || name(a, b),
  }[by];
  // Things named by their streets (js/map/plugins/within) after the others, but when it's closest to a pin first.
  const last = (sort) => (by === "pin" ? sort : (a, b) => (a.near ? 1 : 0) - (b.near ? 1 : 0) || sort(a, b));
  const field = !cmp && String(by).startsWith("field:") ? fields.find((f) => f.key === by.slice(6)) : null;
  const first = (v) => (Array.isArray(v) ? v[0] : v);
  if (field?.type === "number") {
    const n = (i) => (Number.isFinite(i.values?.[field.key]) ? i.values[field.key] : -Infinity);
    return [...items].sort(last((a, b) => n(b) - n(a) || name(a, b)));
  }
  const byField = field && ((a, b) => rank(field.classes.map((c) => c.value), first(a.values?.[field.key])) - rank(field.classes.map((c) => c.value), first(b.values?.[field.key])) || (lowOf(a) ?? Infinity) - (lowOf(b) ?? Infinity) || name(a, b));
  return [...items].sort(last(cmp || byField || name));
}

/** Whether a thing is in view: any of it (inside the area) in the box [w, s, e, n]. */
export function inBox(item, [w, s, e, n]) {
  const inside = item.features.filter((f) => !f.properties._outside);
  item.bbox ||= bboxOf(inside.length ? inside : item.features);
  const b = item.bbox;
  return !!b && b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= s;
}

/** The bounding box [w, s, e, n] of features. */
export function bboxOf(features) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const visit = (c) => {
    if (typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); return; }
    for (const x of c) visit(x);
  };
  for (const f of features) if (f.geometry?.coordinates) visit(f.geometry.coordinates);
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** A point on a feature, for its popup: a point's own, a line's middle vertex, inside an area. */
export function pointOn(f) {
  const g = f.geometry;
  if (g.type === "Point") return g.coordinates;
  if (g.type === "MultiPoint") return g.coordinates[0];
  const line = g.type === "LineString" ? g.coordinates : g.type === "MultiLineString" ? g.coordinates.reduce((a, b) => (b.length > a.length ? b : a)) : null;
  if (line) return line[Math.floor(line.length / 2)];
  const rings = g.type === "Polygon" ? g.coordinates : g.coordinates.reduce((a, b) => (b[0].length > a[0].length ? b : a));
  return polygonLabelPoint(rings);
}

export { isLine };

// A dots layer's groups and how many dots of each in the area, as layerSummary's categories; nothing to list.
function dotsSummary(fc, field) {
  const n = new Map();
  for (const f of fc?.features || []) if (!f.properties?._outside) n.set(f.properties[field?.prop], (n.get(f.properties[field?.prop]) || 0) + 1);
  const categories = (field?.classes || []).filter((c) => n.has(c.value)).map((c) => ({ ...c, id: c.value, n: n.get(c.value), length: 0 }));
  return { items: [], categories, breakdowns: [], unnamed: 0, length: 0, area: 0 };
}
