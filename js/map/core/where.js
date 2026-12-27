// Filters on a layer's fields: "show only" the features whose values pass,
// such as a sheet's rows with no Date sold, 3+ beds, or a price at most
// $1.1M. A layer keeps them as `where`: [{ field, op, value? }], the field
// a plugin field's key ("sheet.c5", "census.income_median"):
//   blank, set      the field has no value / has one
//   >=, <=          a number at least / at most `value` (a number)
//   >, <            a number more / less than `value`
//   in              one of `value`'s classes (a category's values)
//   all             every one of `value`'s classes: for a list ("has": a
//                   park with a dog park and a soccer field)
//   out             none of `value`'s classes: what "hide" keeps of a field
//                   whose classes come from the data ("drop amtrak": the
//                   routes whose operator isn't Amtrak), so a value that
//                   isn't drawn any more stays hidden
// A filter whose field the layer doesn't have (yet: before its data is
// read) passes everything, so nothing vanishes for want of a field.

import { humanize } from "./featureinfo.js";

export const OPS = ["blank", "set", ">=", "<=", ">", "<", "in", "all", "out"];
const NUMERIC = [">=", "<=", ">", "<"];

const valueOf = (field, props) => (field.value ? field.value(props) : props?.[field.prop]);
const isBlank = (v) => v === undefined || v === null || v === "" || (typeof v === "number" && !Number.isFinite(v));

/** Whether a filter is well formed: a field key, a known op, and the value it needs. */
export function isFilter(w) {
  if (!w || typeof w !== "object" || typeof w.field !== "string" || !w.field.includes(".") || !OPS.includes(w.op)) return false;
  if (NUMERIC.includes(w.op)) return Number.isFinite(w.value);
  if (w.op === "in" || w.op === "all" || w.op === "out") return Array.isArray(w.value) && w.value.length > 0 && w.value.every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
  return true;
}

// A value as its classes' values: a fitted field's ;-list split, "none" for none.
const valuesOf = (field, v) => {
  if (!field.fit) return [v === undefined && field.missing !== undefined ? field.missing : v];
  const vs = isBlank(v) ? [] : field.multiple ? String(v).split(";").map((x) => x.trim()).filter(Boolean) : [String(v)];
  return vs.length ? vs : [field.missing];
};

/** Whether the feature's properties pass one filter on `field` (a resolved field). */
export function passes(w, field, props) {
  const v = valueOf(field, props);
  switch (w.op) {
    case "blank": return isBlank(v);
    case "set": return !isBlank(v);
    case ">=": return Number.isFinite(v) && v >= w.value;
    case "<=": return Number.isFinite(v) && v <= w.value;
    case ">": return Number.isFinite(v) && v > w.value;
    case "<": return Number.isFinite(v) && v < w.value;
    case "in": return valuesOf(field, v).some((x) => w.value.includes(x));
    case "all": { const vs = valuesOf(field, v); return w.value.every((x) => vs.includes(x)); }
    case "out": return !valuesOf(field, v).some((x) => w.value.includes(x));
    default: return true;
  }
}

/**
 * A test of features' properties for a layer's filters, given its resolved
 * fields ([{ key, prop, value? … }]); null when no filter applies.
 */
export function filterTest(where = [], fields = []) {
  const tests = (where || []).filter(isFilter).map((w) => [w, fields.find((f) => f.key === w.field)]).filter(([, f]) => f);
  if (!tests.length) return null;
  return (props) => tests.every(([w, f]) => passes(w, f, props));
}

/** The conditions a field can be filtered by: numbers by size, categories by value, anything by being blank. */
export function opsFor(field) {
  if (field?.type === "number") return [">=", "<=", "blank", "set"];
  if (field?.classes?.length) return ["in", "out", "blank", "set"];
  return ["blank", "set"];
}

/** An op as words, for the panel's choices. */
export const OP_WORDS = { blank: "is blank", set: "has a value", ">=": "at least", "<=": "at most", ">": "more than", "<": "less than", in: "any of", all: "all of", out: "isn't" };

/**
 * How the layer editor shows a filter on `field` (chat-maps/website#168), given
 * how many values it can pick from: { kind, label, match, many }.
 *   kind   "classes" (pick values), "number" (at least / at most), "text" (blank / has a value)
 *   label  say the field's name; not for one whose values name themselves (selfNamed: "open now", "closed now")
 *   match  a list (multiple): "any of" or "all of" its values
 *   many   too many values to show them all: the commonest and the picked ones, and a list to add from
 */
export function filterCard(field, choices = 0) {
  if (field?.type === "number") return { kind: "number", label: true, match: false, many: false };
  if (field?.fit || field?.classes?.length) return { kind: "classes", label: !field.selfNamed, match: !!field.multiple, many: choices > 10 };
  return { kind: "text", label: true, match: false, many: false };
}

const picks = (w) => w.op === "in" || w.op === "all";

/** The layer's filters with `value` picked or unpicked on `key`'s field: none left, no filter. */
export function toggleValue(where = [], key, value) {
  const i = (where || []).findIndex((w) => w.field === key && picks(w));
  if (i < 0) return [...(where || []), { field: key, op: "in", value: [value] }];
  const w = where[i];
  const value2 = w.value.includes(value) ? w.value.filter((v) => v !== value) : [...w.value, value];
  return value2.length ? where.map((x, j) => (j === i ? { ...w, value: value2 } : x)) : where.filter((_, j) => j !== i);
}

/** The layer's filters with `key`'s picked values matched by `op`: "in" (any of) or "all" (all of). */
export const setMatch = (where = [], key, op) => (where || []).map((w) => (w.field === key && picks(w) ? { ...w, op } : w));

/** A filter as a short phrase: "Date sold: blank", "Beds ≥ 3", "Price ≤ $1.1M", "scenario: us or either". */
export function describeFilter(w, field) {
  const label = field?.label || w.field;
  const num = (v) => (field?.format ? field.format(v) : String(v));
  switch (w.op) {
    case "blank": return `${label}: blank`;
    case "set": return `${label}: has a value`;
    case ">=": return `${label} ≥ ${num(w.value)}`;
    case "<=": return `${label} ≤ ${num(w.value)}`;
    case ">": return `${label} > ${num(w.value)}`;
    case "<": return `${label} < ${num(w.value)}`;
    case "in":
    case "all":
    case "out": {
      // (A fitted field's values as its chips say them: "Italian", "no cuisine given".)
      const fitted = (v) => (v === field.missing ? field.none || `no ${label} given` : humanize(v));
      const names = w.value.map((v) => field?.classes?.find((c) => c.value === v)?.label ?? (field?.fit ? fitted(v) : String(v)));
      const and = w.op === "all" ? "and" : "or";
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} ${and} ${names.at(-1)}` : names[0];
      // Values that say what they are ("open now", "closed now"): only them.
      if (field?.selfNamed && w.op !== "out") return list;
      return `${label}: ${w.op === "out" ? "not " : ""}${list}`;
    }
    default: return label;
  }
}

// Ops that replace each other on a field: a field is blank or not, has one lower and one upper bound, one list of values.
const KIND = { blank: "has", set: "has", ">=": "low", ">": "low", "<=": "high", "<": "high", in: "in", all: "in", out: "in" };

/** The layer's filters with `w` added: one of each kind per field (a new one replaces its like: blank and set, at least and more than…). Values hidden add up: "drop amtrak", then "drop via rail". */
export function addFilter(where = [], w) {
  const like = (x) => x.field === w.field && KIND[x.op] === KIND[w.op];
  const had = w.op === "out" && (where || []).find((x) => x.field === w.field && x.op === "out");
  if (had) w = { ...w, value: [...new Set([...had.value, ...w.value])] };
  return [...(where || []).filter((x) => !like(x)), w];
}

// ---- filters asked for in the chat ----
// "only houses without a date sold", "hide the ones with a date sold",
// "only 3+ beds", "price under 1.1M", "only scenario us", "show all again":
// the message's words matched to the labels of a layer's fields (a sheet's
// column headers, a plugin's facts). Only a whole condition counts (a field
// and what it must be), so other messages aren't taken for filters.

const STOP = new Set(["a", "an", "the", "of", "or", "and", "to", "in", "on", "by", "for", "is", "are", "with", "per", "vs", "age"]);
// Words as compared: lower case, letters and digits, a plural "s" off ("beds" ~ "Beds", "bed").
const stem = (w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
const wordsOf = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map(stem);
const labelWords = (label) => [...new Set(wordsOf(label).filter((w) => !STOP.has(w) && !/^\d+$/.test(w)))];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const KEEP = /\b(?:only|just|keep|limit|restrict|filter(?! out)|narrow)\b/;
const HIDE = /\b(?:hide|exclude|drop|remove|filter\s+out|get\s+rid\s+of|skip|ignore|leave\s+out|take\s+out)\b/;
const BLANK_CUE = /\b(?:without|with\s+no|no|missing|lacking|lacks?|blank|empty|unset|not\s+set|has\s+no|have\s+no|hasn'?t|haven'?t|doesn'?t\s+have|don'?t\s+have|isn'?t\s+set|unknown|none)\b/;
const SET_CUE = /\b(?:with|has|have|having|set|filled(?:\s+in)?|known|any)\b/;
const NOT = /\b(?:not|isn'?t|except|but\s+not|other\s+than)\b/;

// A number as typed: "3", "1.1M", "$900k", "1,100,000", "5%".
const NUM = String.raw`\$?\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(k|m|mil|million|thousand|%)?(?![\p{L}\d])`;
const toNumber = (n, unit) => {
  const v = Number(n.replace(/,/g, ""));
  // (A percentage as said: fields keep them as 0–100.)
  const times = { k: 1e3, thousand: 1e3, m: 1e6, mil: 1e6, million: 1e6 }[unit?.toLowerCase()] || 1;
  return Math.round(v * times * 1e6) / 1e6;
};
// Comparisons, each with where its number is: the ops it gives (op, then the number's group).
const COMPARE = [
  [String.raw`between\s+${NUM}\s+(?:and|to)\s+${NUM}`, [[">=", 1], ["<=", 3]]],
  [String.raw`${NUM}\s*(?:to|-|–)\s*${NUM}`, [[">=", 1], ["<=", 3]]],
  [String.raw`${NUM}\s*\+`, [[">=", 1]]],
  [String.raw`${NUM}\s+(?:or|and)\s+(?:more|over|up|higher|above|greater|bigger|larger)`, [[">=", 1]]],
  [String.raw`${NUM}\s+(?:or|and)\s+(?:less|fewer|under|below|lower|smaller)`, [["<=", 1]]],
  [String.raw`(?:at\s+least|min(?:imum)?|no\s+less\s+than|not\s+less\s+than|>=|≥)\s*${NUM}`, [[">=", 1]]],
  [String.raw`(?:at\s+most|max(?:imum)?|no\s+more\s+than|not\s+more\s+than|up\s+to|<=|≤)\s*${NUM}`, [["<=", 1]]],
  [String.raw`(?:since|from)\s+${NUM}`, [[">=", 1]]],
  [String.raw`(?:more\s+than|over|above|greater\s+than|bigger\s+than|larger\s+than|higher\s+than|taller\s+than|longer\s+than|after|newer\s+than|>)\s*${NUM}`, [[">", 1]]],
  [String.raw`(?:less\s+than|fewer\s+than|under|below|lower\s+than|smaller\s+than|shorter\s+than|cheaper\s+than|before|older\s+than|<)\s*${NUM}`, [["<", 1]]],
].map(([re, ops]) => [new RegExp(re, "iu"), ops]);
const EXACT = new RegExp(String.raw`(?:^|[^\p{L}\d.$])${NUM}`, "iu");
// The opposite of each op, for "hide": hide under 1M is at least 1M.
const FLIP = { ">=": "<", "<=": ">", ">": "<=", "<": ">=", blank: "set", set: "blank" };

// A field's units (field.units: { word: factor }) said after a number, as a pattern: the
// longest first ("metres" before "m").
const unitsRe = (field) => {
  const us = Object.keys(field?.units || {}).sort((a, b) => b.length - a.length);
  return us.length ? new RegExp(String.raw`(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(${us.map(esc).join("|")})(?![\p{L}\d])`, "giu") : null;
};
/** A clause with the field's units said turned into its own ("10,000 feet": "3048"). */
export function inUnits(clause, field) {
  const re = unitsRe(field);
  if (!re) return clause;
  return clause.replace(re, (_, n, u) => String(Number((Number(n.replace(/,/g, "")) * field.units[Object.keys(field.units).find((k) => k.toLowerCase() === u.toLowerCase())]).toPrecision(6))));
}
const saidWith = (clause, field) => { const re = unitsRe(field); return !!re && re.test(clause); };

/** The numbers condition in a clause (its field's own numbers, "Assessed price 2026", aside): ops, or null. */
function numberCondition(clause, field) {
  let c = inUnits(clause, field);
  for (const n of String(field.label).match(/\d+/g) || []) c = c.replace(new RegExp(`(?<![\\d.,])${n}(?![\\d.,])`, "g"), " ");
  for (const [re, ops] of COMPARE) {
    const m = re.exec(c);
    if (m) return ops.map(([op, g]) => ({ op, value: toNumber(m[g], m[g + 1]) }));
  }
  // A bare number ("only 3 beds"): exactly that.
  const m = EXACT.exec(c);
  if (m) {
    const value = toNumber(m[1], m[2]);
    return [{ op: ">=", value }, { op: "<=", value }];
  }
  return null;
}

/** The values of a category field named in a clause ("us or either", "not townhouse"), of those `among`: an "in" condition, or null. */
function classCondition(clause, field, among = field.classes || []) {
  // Longest phrases first, each taking its words: "local chain" is Local chain, not Chain too.
  // A class's phrases: its label, and the other words for it (`words`: "driving range").
  let words = ` ${wordsOf(clause).join(" ")} `;
  const phrase = (t) => ` ${wordsOf(t).join(" ")} `;
  // (The missing class by its words only: "no cuisine given" isn't asked for by its label.)
  const said = among.flatMap((c) => [...(c.value !== field.missing ? [c.label] : []), ...(c.words || [])].filter((t) => wordsOf(t).length).map((t) => [c, phrase(t)])).sort((a, b) => b[1].length - a[1].length);
  const named = [];
  for (const [c, ph] of said) {
    if (!words.includes(ph)) continue;
    if (!named.includes(c)) named.push(c);
    words = words.split(ph).join(" | ");
  }
  // A field whose values are long names (an OSM tag's: field.partial) by some of their
  // words too ("only waterloo catholic": Waterloo Catholic District School Board).
  if (!named.length && field.partial) {
    const asked = wordsOf(clause).filter((w) => !STOP.has(w) && !CUES.has(w));
    if (asked.length) named.push(...among.filter((c) => c.value !== field.missing && c.value !== "other" && asked.every((w) => wordsOf(c.label).includes(w))));
  }
  if (!named.length) return null;
  named.sort((a, b) => among.indexOf(a) - among.indexOf(b));
  const others = field.classes.filter((c) => !named.includes(c)).map((c) => c.value);
  // "isn't X": the others (a field's blank too).
  if (NOT.test(clause)) return others.length ? [{ op: "in", value: others }] : null;
  return [{ op: "in", value: named.map((c) => c.value) }];
}

// A message's words that ask for a filter, not for a value (classCondition's partial names).
const CUES = new Set(["only", "just", "keep", "limit", "restrict", "filter", "narrow", "hide", "exclude", "drop", "remove", "skip", "ignore", "leave", "take", "out", "get", "rid", "show", "me", "those", "one", "them", "run", "operated", "owned", "not", "isn't", "except", "but", "than", "please"].map(stem));

// A tag that says yes or no (field.yes: js/map/plugins/tags), asked for by one of its words
// (field.words): "only with showers", "only delivery", "without wifi"; and right before the
// layer's thing, for some (field.before): "vegan restaurants". Only with such a cue: "showers"
// alone asks for showers.
const NAMED_WITH = String.raw`(?:(?:that|which|who)\s+)?(?:with(?:out)?|has|have|having|offer(?:s|ing)?|allow(?:s|ing)?|lack(?:s|ing)?)\s+(?:(?:no|a|an|any|free)\s+)*`;
const phraseRe = (words) => `(?:${words.map((w) => w.split(/\s+/).map((x) => esc(x) + "(?:e?s)?").join(String.raw`[\s:_-]+`)).sort((a, b) => b.length - a.length).join("|")})`;
const INSIDE = new Set(["toilets", "drinking_water", "bbq", "swimming_pool", "shower"]);
// Things a tag's word may only be the start of: a dog park isn't dogs, covered parking isn't covered.
const OF_ANOTHER = String.raw`\s+(?:parks?|parking|paths?|trails?|runs?|bays?|stalls?|stools?|shops?|stores?|markets?|courts?|books?|clothes)(?![\p{L}\p{N}])`;
const ALLOWED = /^(?:allowed|welcome|friendly|permitted|available)$/;
// Whether a word is the layer's thing ("bakeries": Bakery).
const isThing = (w, layerWords) => { const t = (w || "").trim().toLowerCase(); return layerWords.includes(stem(t)) || layerWords.includes(t.replace(/ies$/, "y")); };
const ofAnother = (clause, f, layerWords) => {
  const m = f.words && new RegExp(String.raw`(?<![\p{L}\p{N}])(${NAMED_WITH})?${phraseRe(f.words)}(${OF_ANOTHER})`, "iu").exec(clause);
  // ("only lit paths", of paths, is lit.)
  return !!m && !(!m[1] && isThing(m[2], layerWords));
};
/** Where a clause asks for a yes-or-no tag: { field, conds }, or null. */
function yesCondition(clause, fields, layerWords = [], cued = false) {
  // (What's inside an area, "parks with toilets", is its own field: js/map/plugins/inside.)
  const inside = fields.some((f) => f.plugin === "inside");
  let best = null;
  for (const f of fields) {
    if (!f.yes || (inside && INSIDE.has(f.name))) continue;
    const words = f.words.filter((w) => !wordsOf(w).every((x) => layerWords.includes(x)));
    if (!words.length) continue;
    const m = new RegExp(String.raw`(?<![\p{L}\p{N}])(${NAMED_WITH})?(?:diet:)?(${phraseRe(words)})(?![\p{L}\p{N}])(\s+[\p{L}]+)?`, "iu").exec(clause);
    if (!m) continue;
    const before = f.before && isThing(m[3], layerWords);
    // (Said on its own with "only": what else it says is the cue's, or the layer's name.)
    const rest = wordsOf(clause.replace(m[0].slice(0, m[0].length - (m[3] || "").length), " ")).filter((w) => !CUES.has(w) && !STOP.has(w) && w !== "no" && !layerWords.includes(w));
    if (!(m[1] || before || ALLOWED.test((m[3] || "").trim().toLowerCase()) || (cued && !rest.length))) continue;
    if (!best || m[2].length > best.said.length) best = { f, m, said: m[2] };
  }
  if (!best) return null;
  const { f, m } = best, known = (f.classes || []).map((c) => c.value).filter((v) => v !== f.missing && v !== "other");
  const yes = known.length ? known.filter((v) => !f.notYes.has(v)) : f.yes;
  const no = /^(?:(?:that|which|who)\s+)?(?:without|lack)|\bno\s+$/i.test(m[1] || "") ? [...(known.length ? known.filter((v) => f.notYes.has(v) && v !== "limited") : ["no"]), f.missing] : null;
  const value = no || yes;
  if (!value.length) return null;
  return { field: f, conds: [{ op: "in", value }] };
}

/** A message without the words that asked for a yes-or-no tag ("restaurants with delivery": "restaurants"). */
export const withoutYesWords = (text, field) => String(text).replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${NAMED_WITH})?(?:diet:)?${phraseRe(field.words)}(?:\s+(?:allowed|welcome|friendly|permitted|available|options?|food|access))?(?![\p{L}\p{N}])`, "giu"), " ").replace(/\s+/g, " ").trim();

// Classes too generic to name a field by themselves ("yes"), and too short.
const VAGUE = new Set(["yes", "no", "y", "n", "true", "false", "none", "other", "blank", "maybe", "unknown"]);

/**
 * The fields a clause names: those whose labels' words it uses most (a
 * field whose words are among another's matched doesn't count: "date sold"
 * is Date sold, not Date listed). Several with the same words are a choice.
 */
export function fieldsNamed(clause, fields) {
  const said = new Set(wordsOf(clause));
  // (With a number: a number field's other words, and its units, name it too: "higher than 3000", "3000 m".)
  const numeric = new RegExp(NUM, "iu").test(clause);
  const also = (f) => (numeric && f.type === "number" ? [...new Set((f.says || []).flatMap(wordsOf))].filter((w) => said.has(w)).concat(saidWith(clause, f) ? ["#unit"] : []) : []);
  const hits = fields.map((f) => ({ f, got: [...labelWords(f.label).filter((w) => said.has(w)), ...also(f)] })).filter((h) => h.got.length);
  const best = Math.max(0, ...hits.map((h) => h.got.length));
  const top = hits.filter((h) => h.got.length === best);
  // A tie goes to the one whose own number is said too ("assessed price 2026").
  const numbers = (h) => (String(h.f.label).match(/\d+/g) || []).filter((n) => said.has(n)).length;
  const most = Math.max(0, ...top.map(numbers));
  const left = top.filter((h) => numbers(h) === most);
  // An OSM tag's field (js/map/plugins/tags) only if its words are all said, where one's are
  // ("operator": operator, not operator type). (Others stay a choice: "price", Price or Starting price.)
  const whole = left.filter((h) => h.got.length === labelWords(h.f.label).length);
  return (whole.length ? left.filter((h) => whole.includes(h) || !h.f.tag) : left).map((h) => h.f);
}

/** One clause's filters, on one of `fields`: { field, conds } for each field it could mean, or null. */
function clauseFilters(clause, fields, layerWords = [], cued = false) {
  fields = fields.filter((f) => !ofAnother(clause, f, layerWords));
  const yes = yesCondition(clause, fields, layerWords, cued);
  if (yes) return [{ ...yes, sure: true }];
  // (A number field's classes are its colours' ranges, not values to name.)
  const conds = (f) => (f.type === "number" ? numberCondition(clause, f) : f.classes?.length ? classCondition(clause, f) : null) || hasCondition(clause);
  // (The layer's own name isn't a field's: "no fill for ski areas" isn't area (km²). Once
  // each, so "ski areas with an area" still is.)
  const left = [...layerWords];
  const unnamed = (clause.match(/[\p{L}\p{N}]+/gu) || []).filter((w) => { const i = left.indexOf(stem(w)); if (i < 0) return true; left.splice(i, 1); return false; }).join(" ");
  const named = fieldsNamed(unnamed, fields);
  // Only fields the condition suits: a number for a number field.
  const numeric = new RegExp(NUM, "iu").test(clause);
  let fit = named.map((f) => ({ field: f, conds: conds(f) })).filter((x) => x.conds);
  if (numeric && fit.some((x) => x.field.type === "number")) fit = fit.filter((x) => x.field.type === "number");
  // A percentage said ("5%") is of a percentage field; an amount ("1.1M", "$900k") isn't.
  const unit = new RegExp(NUM, "iu").exec(clause);
  const pct = unit?.[2] === "%", amount = /^\$/.test(unit?.[0] || "") || /^(?:k|m|mil|million|thousand)$/i.test(unit?.[2] || "");
  if (fit.length > 1 && (pct || amount)) {
    const suits = fit.filter((x) => (x.field.unit === "%") === pct);
    if (suits.length) fit = suits;
  }
  if (fit.length) return fit;
  // No field named, a comparison ("peaks over 3000"): the layer's one number field that says
  // a number alone is its (bare), unless the number has a unit that isn't one of its ("over 5 km").
  const nums = fields.filter((f) => f.type === "number" && f.bare);
  if (nums.length === 1 && COMPARE.some(([re]) => re.test(clause))) {
    const f = nums[0], c = inUnits(clause, f);
    const other = new RegExp(String.raw`\d(?:[\d,]*\.?\d*)\s*(?!(?:and|or|to)\b)\p{L}`, "iu").test(c.replace(/\b(?:k|m|mil|million|thousand)\b(?=\s*(?:$|[^\p{L}]))/giu, ""));
    const conds = other ? null : numberCondition(clause, f);
    if (conds) return [{ field: f, conds }];
  }
  // No field named: a category's value alone ("only townhouses"; not a value that's a filter's own
  // word, takeaway=only), not in
  // the layer's name ("hide the houses" isn't Building Type: House).
  const own = new Set(layerWords);
  clause = (clause.match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !own.has(stem(w))).join(" ");
  const byClass = fields.filter((f) => f.type !== "number" && f.classes?.length).map((f) => {
    const conds = classCondition(clause, f, f.classes.filter((x) => !VAGUE.has(String(x.label).toLowerCase()) && String(x.label).length >= 3 && !wordsOf(x.label).every((w) => CUES.has(w))));
    return conds && { field: f, conds };
  }).filter(Boolean);
  // Several fields' values said: the ones whose values take in most of the words ("waterloo
  // catholic": an operator, Waterloo Catholic District School Board, not the denomination Catholic).
  const said = wordsOf(clause);
  const covered = (x) => x.conds[0].op !== "in" ? 0 : said.filter((w) => x.conds[0].value.some((v) => wordsOf(x.field.classes.find((c) => c.value === v)?.label || "").includes(w))).length;
  const most = Math.max(0, ...byClass.map(covered));
  const best = byClass.length > 1 ? byClass.filter((x) => covered(x) === most) : byClass;
  return best.length ? best : null;
}

/** A message without a number filter's own words (its comparison, its number and units, the
 *  field's other words): what's left asks for the thing ("peaks over 3000 m in Jasper": "peaks
 *  in Jasper"). */
export function withoutNumberWords(text, field) {
  let t = inUnits(String(text), field);
  for (const [re] of COMPARE) t = t.replace(new RegExp(re.source, "giu"), " ");
  for (const w of field.says || []) t = t.replace(new RegExp(String.raw`(?<![\p{L}])${esc(w)}(?![\p{L}])`, "giu"), " ");
  return t.replace(/\s+/g, " ").trim();
}

// Blank or not: "without a date sold", "with a garage".
function hasCondition(clause) {
  if (BLANK_CUE.test(clause)) return [{ op: "blank" }];
  if (SET_CUE.test(clause)) return [{ op: "set" }];
  return null;
}

/** For "hide": the conditions that keep the rest. (A range hidden can't be one filter: null.) */
function flip(conds, field) {
  if (conds.length === 1 && FLIP[conds[0].op]) return [{ ...conds[0], op: FLIP[conds[0].op] }];
  if (conds.length === 1 && conds[0].op === "in") {
    // Classes from the data: the ones hidden, so they stay hidden when the classes are fitted again.
    if (field.fit) return [{ op: "out", value: conds[0].value }];
    const rest = (field.classes || []).map((c) => c.value).filter((v) => !conds[0].value.includes(v));
    return rest.length ? [{ op: "in", value: rest }] : null;
  }
  return null;
}

const CLEAR = /^\W*(?:(?:please\s+)?(?:clear|remove|drop|reset|turn\s+off|undo|lose|delete)\s+(?:all\s+)?(?:the\s+|my\s+)?(?:filters?|filtering)|unfilter|no\s+(?:more\s+)?filters?|stop\s+filtering|show\s+(?:all|everything|every\s+\w+|them\s+all)(?:\s+(?:of\s+them|the\s+\w+|\w+))?\s+again|show\s+(?:all|everything)(?:\s+of\s+them)?)\W*$/i;
const UNFILTER_ONE = /\b(?:clear|remove|drop|reset|turn\s+off|undo|lose|delete)\s+(?:the\s+)?(.+?)\s+filter\b|\bstop\s+filtering\s+(?:by|on)\s+(.+)$|\bno\s+(.+?)\s+filter\b/i;

/**
 * A filter asked for in a message, on a layer with fields.
 * @param {string} text
 * @param {{layer: object, fields: object[]}[]} layers  the map's layers with their resolved fields (newest last)
 * @param {string[]} [recent]  the ids of the layers the last message changed, preferred
 * @returns {null | {layer: string, where: object[], what: string}
 *   | {choices: {layer: string, where: object[], what: string, label: string}[], ask: string}}
 *   where: the layer's filters as they'd be; what: what changed, in words; choices: one per field the words could mean.
 */
// The layers the message names: those with the most of their label's words in
// it ("ski areas" names the ski areas, not the ski lifts, which share "ski").
function mostNamed(layers, said) {
  const hits = layers.map((x) => labelWords(x.layer.label || "").filter((w) => said.has(w)).length);
  const most = Math.max(0, ...hits);
  return most ? layers.filter((_, i) => hits[i] === most) : [];
}

export function filterRequest(text, layers, recent = []) {
  const withFields = layers.filter((x) => x.fields?.some((f) => f.label));
  if (!withFields.length) return null;
  const lower = String(text).toLowerCase().replace(/[“”]/g, '"').trim();
  // Which layer: one its words name, else the one the last message changed, else the newest with fields.
  const said = new Set(wordsOf(lower));
  const named = mostNamed(withFields, said);
  const pool = named.length ? named : withFields;
  const order = [...pool].sort((a, b) => recent.includes(b.layer.id) - recent.includes(a.layer.id));
  const filtered = pool.filter((x) => x.layer.where?.length);
  // Every filter off: "show all again", "clear the filters".
  if (CLEAR.test(lower)) {
    const l = (filtered.find((x) => recent.includes(x.layer.id)) || filtered.at(-1))?.layer;
    return l ? { layer: l.id, where: [], what: "every filter off" } : null;
  }
  // One off: "remove the beds filter".
  const one = UNFILTER_ONE.exec(lower);
  if (one) {
    const words = one[1] || one[2] || one[3];
    for (const x of filtered) {
      const fs = fieldsNamed(words, x.fields.filter((f) => x.layer.where.some((w) => w.field === f.key)));
      if (fs.length === 1) return { layer: x.layer.id, where: x.layer.where.filter((w) => w.field !== fs[0].key), what: `no filter on ${fs[0].label}` };
    }
    return null;
  }
  // ("no indian restaurants": a message that starts with "no" hides them.)
  const hide = (HIDE.test(lower) && !KEEP.test(lower.split(HIDE)[0])) || /^(?:please\s+)?no\s/.test(lower);
  // "between 2 and 4" is one clause; clauses split at "and", commas, "but".
  const clauses = lower.replace(/\bbetween\s+(\S+)\s+and\s+/g, "between $1 to ").split(/\s*(?:,(?!\d)|;|\band\b|\bbut\b|\balso\b)\s*/).filter(Boolean);
  for (const { layer, fields } of order) {
    const usable = fields.filter((f) => f.label);
    // ("with a patio and wifi": the "with" goes for what follows too.)
    let listed = false;
    const parts = clauses.map((c) => { const p = clauseFilters(c, usable, labelWords(layer.label || ""), KEEP.test(lower) || hide || listed); listed = !!p?.[0].sure; return p; }).filter(Boolean);
    if (!parts.length) continue;
    // A comparison or blank/set on its own ("price under 1.1M") counts; a
    // category's value only with "only"/"hide" ("only townhouses"), or said with its field ("scenario us").
    const cued = KEEP.test(lower) || hide;
    const kept = parts.filter((p) => cued || p.some((x) => x.sure || x.conds[0].op !== "in" || fieldsNamed(lower, [x.field]).length));
    if (!kept.length) continue;
    const toWhere = (x) => {
      const conds = hide ? flip(x.conds, x.field) : x.conds;
      return conds && conds.map((c) => ({ field: x.field.key, ...c }));
    };
    const sure = kept.filter((p) => p.length === 1);
    const unsure = kept.filter((p) => p.length > 1);
    const base = sure.map((p) => toWhere(p[0])).filter(Boolean).flat();
    const build = (extra = []) => {
      const adds = [...base, ...extra];
      const where = adds.reduce(addFilter, layer.where || []);
      const what = adds.map((w) => describeFilter(w, usable.find((f) => f.key === w.field))).join(", ");
      return { layer: layer.id, where, what: `only ${what}` };
    };
    // Words that could mean several fields: one choice each (with the rest of the message's filters).
    if (unsure.length) {
      const choices = unsure[0].map((x) => ({ ...build(toWhere(x) || []), label: x.field.label })).filter((c) => c.where.length);
      return choices.length ? { choices, ask: "which of these?" } : null;
    }
    if (!base.length) return null;
    return build();
  }
  return null;
}

// ---- colour by a field, asked for in the chat ----
// "colour houses by price", "shade them by beds": a layer's field it may be
// coloured by (a sheet's column, a plugin's figure), its label's words in
// the message after "by". Words that fit several are a choice.
const COLOUR_BY = /\b(?:colou?r(?:ed|s)?|shade[ds]?|tint(?:ed)?)\b[\s\S]*?\bby\s+(.+?)[\s.!?]*$/i;

/** Where a message asks to colour by something ("cafes coloured by chain"): the index its words start at, or -1. */
export const colourByAt = (text) => COLOUR_BY.exec(String(text))?.index ?? -1;

/**
 * @param {string} text
 * @param {{layer: object, fields: object[]}[]} layers  the map's layers with their resolved fields (newest last)
 * @param {string[]} [recent]  the ids of the layers the last message changed, preferred
 * @returns {null | {layer: string, field: string, what: string} | {choices: {layer: string, colorBy: string, what: string, label: string}[], ask: string}}
 */
export function colorRequest(text, layers, recent = []) {
  const m = COLOUR_BY.exec(String(text));
  if (!m) return null;
  const withFields = layers.filter((x) => x.fields?.some((f) => f.colorBy && f.label));
  if (!withFields.length) return null;
  const said = new Set(wordsOf(text));
  const named = mostNamed(withFields, said);
  const order = [...(named.length ? named : withFields)].sort((a, b) => recent.includes(b.layer.id) - recent.includes(a.layer.id));
  for (const { layer, fields } of order) {
    const fs = fieldsNamed(m[1], fields.filter((f) => f.colorBy && f.label));
    if (fs.length === 1) return { layer: layer.id, field: fs[0].key, what: fs[0].label };
    if (fs.length > 1) return { choices: fs.map((f) => ({ layer: layer.id, colorBy: f.key, what: `coloured by ${f.label}`, label: f.label })), ask: "which of these?" };
  }
  return null;
}
