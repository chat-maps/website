// Statistics Canada census figures by area: a layer's source (its features
// aren't in OpenStreetMap). The files (built by tools/census/ on the
// claude/census-data branch) are FlatGeobuf, read for the map's box only, one
// per year and level; manifest.json describes every file's fields, and the
// fields here are made from it, not listed by hand.
//
// A census layer: source { plugin: "census", level: "ct", year: 2021 }.
// Levels: "ct" census tracts (cities only), "da" dissemination areas, "points" a point per populated dissemination block, drawn as a
// heatmap of people (js/core/heat.js). The blocks as areas ("db") are too
// many to draw: a request for them gets the points. For a box up to about
// a city's (OUTLINES_KM2), the points are read from the blocks' outlines
// instead, each block's people spread over its shape (js/core/scatter.js):
// a big suburban block is otherwise one bright blob at its middle (#16).

import { scatter, seedOf } from "../../core/scatter.js";
const BASE = "https://chat-maps-r2.cldellow.com/census";
const VERSION = "v1";
export const LEVELS = { ct: "census tract", da: "dissemination area", points: "block" };
const FILES = { points: "db-points" };
const AREAS = ["da", "ct"]; // the levels drawn as areas, finest first
// The biggest box (km²) whose blocks are read as outlines (all of Toronto,
// ~1,300 km², is ~10 MB of them, against ~3 MB of points); past it, points.
export const OUTLINES_KM2 = 1500;
const boxKm2 = ([minX, minY, maxX, maxY]) => (maxX - minX) * 111.32 * Math.cos((((minY + maxY) / 2) * Math.PI) / 180) * (maxY - minY) * 110.57;
const fileFor = (year, level) => `census-${year}-${FILES[level] || level}.fgb`;
const dir = (year) => `${BASE}/${year}/${VERSION}`;

// The manifests read so far, by year: { credit, licence_url, files: { [file]: { level, fields } } }.
const manifests = new Map();
function loadManifest(year, fetchFn = globalThis.fetch) {
  if (!manifests.has(year)) {
    const p = fetchFn(`${dir(year)}/manifest.json`).then((r) => {
      if (!r.ok) throw new Error(`census ${year}: manifest HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => manifests.delete(year));
    manifests.set(year, p);
  }
  return manifests.get(year);
}
// Read already, for what must answer at once (fields, credit).
const known = new Map();

// The reader (js/vendor/flatgeobuf-geojson.min.js, a UMD build that sets globalThis.flatgeobuf).
let reader;
const fgb = () => (reader ??= import("../../vendor/flatgeobuf-geojson.min.js").then(() => globalThis.flatgeobuf));

const DIGITS = new Intl.NumberFormat("en", { maximumSignificantDigits: 3 });
const round1 = (x) => Math.round(x * 10) / 10;
// "$62k", "$1.2M"; plain numbers to 3 digits.
// (Rounded before the unit is picked: $999,990 is "$1M", not "$1,000k".)
const dollars = (v) => { const r = Number(v.toPrecision(3)); return Math.abs(r) >= 1e6 ? `$${DIGITS.format(r / 1e6)}M` : Math.abs(r) >= 1e4 ? `$${DIGITS.format(r / 1e3)}k` : `$${DIGITS.format(r)}`; };
// "median household income (2020, $)" → "median household income (2020)": the unit shows in the number.
const plainLabel = (label) => label.replace(/,\s*(\$|%)\)/, ")").replace(/\s*\((\$|%)\)/, "");

// What people say for a figure (the chat, js/core/parse.js), besides its own label.
const SAID = {
  hh_renter: ["renters", "renter", "renting", "rental households", "tenants"],
  hh_owner: ["homeowners", "home owners", "owners", "home ownership"],
  age_65plus: ["seniors", "elderly", "older people", "older adults", "retirees", "over 65", "65 and over", "65 plus"],
  age_85plus: ["over 85", "85 and over"],
  age_20_34: ["young adults"],
  age_median: ["median age", "average age", "ages"],
  density: ["population density", "density", "people per square km", "people per km2", "how dense", "where people live", "population heatmap", "heatmap"],
  pop: ["population", "how many people"],
  hh_income_median: ["income", "incomes", "median income", "household income", "median household income", "household incomes", "wealth", "rich and poor", "wealthy"],
  income_median: ["individual income", "personal income"],
  lim_at_pct: ["low income", "poverty", "poor"],
  lim_at_kids_pct: ["child poverty"],
  commute_transit: ["transit commuters", "transit commuting", "public transit commuters", "transit to work", "take transit to work", "transit use", "transit ridership", "bus commuters"],
  commute_walk: ["walking commuters", "walk to work", "people who walk to work"],
  commute_bike: ["cycling commuters", "bike commuters", "bicycle commuters", "bike to work", "cycle to work", "people who bike to work"],
  commute_active: ["walking and cycling commuters", "walking or cycling commuters", "walk or bike", "walk or bike to work", "walk or cycle to work", "active commuters", "active transportation", "walking and cycling to work", "walking and biking"],
  commute_car: ["car commuters", "driving commuters", "drive to work", "drivers", "car dependence"],
  work_home: ["work from home", "working from home", "remote workers", "remote work"],
  tenant_shelter30_pct: ["shelter cost", "shelter costs", "housing affordability", "affordability", "unaffordable housing", "rent burden", "housing costs", "housing cost", "housing stress"],
  owner_shelter30_pct: ["owner shelter costs", "mortgage stress"],
  rent_median: ["median rent", "rents", "rent prices", "average rent"],
  dwelling_value_median: ["home values", "house prices", "home prices", "property values", "dwelling values", "house values"],
  core_need: ["core housing need", "housing need"],
  immigrants: ["immigrants", "immigration", "foreign born"],
  immigrants_recent: ["recent immigrants", "newcomers"],
  vismin: ["visible minorities", "visible minority", "diversity"],
  indigenous: ["indigenous people", "indigenous population", "first nations"],
  mother_french: ["francophones", "french speakers"],
  bilingual: ["bilingual", "bilingualism"],
  bachelor_plus: ["university degree", "university degrees", "degree holders", "university degree holders", "university educated", "education", "educated"],
  unemployment_pct: ["unemployment", "unemployment rate", "jobless"],
  participation_pct: ["labour force participation", "participation rate"],
  dwell_detached: ["single family homes", "single detached"],
  dwell_apt5plus: ["high rises", "highrise apartments"],
  dwell_condo: ["condos", "condominiums"],
  hh_1person: ["people living alone", "living alone", "one person households", "singles"],
  hh_one_parent: ["single parents", "lone parents", "one parent families", "single parent families"],
  hh_couple_kids: ["families with kids", "families with children", "couples with kids", "couples with children"],
  hh_size_avg: ["household size", "household sizes"],
  moved_1yr: ["movers", "people who moved"],
  built_pre1961: ["old housing", "older homes", "older housing"],
  built_2001plus: ["new housing", "newer homes", "new construction"],
};
// Where a figure is best shown, unless a level is said: density as a heatmap of blocks' people.
const PREFER = { density: { level: "points" } };
// A label as chat words: "median household income (2020, $)" → "median household income".
const asWords = (label) => label.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^\p{L}\p{N}+]+/gu, " ").trim();

// Topics for the "colour by" list, until the files' fields carry their own
// `group` (asked for in #11): by the field's name, in this order.
const GROUPS = [
  ["People", /^(pop|dwellings|density|age_|moved_)/],
  ["Households", /^hh_(1person|size_avg|couple_kids|one_parent)$/],
  ["Housing costs", /^(core_need|owner_shelter|tenant_shelter|dwelling_value|rent_)/],
  ["Housing", /^(dwell_|hh_owner|hh_renter|built_|major_repairs)/],
  ["Income", /(income|^lim_at|^gov_transfers)/],
  ["Getting to work", /^(commute_|work_home)/],
  ["Work and school", /^(participation|unemployment|ind_|bachelor)/],
  ["Origins and language", /^(immigrants|non_permanent|vismin|indigenous|mother_|home_|bilingual)/],
];
const ORDER = GROUPS.map(([g]) => g);
const groupOf = (d) => d.group || GROUPS.find(([, re]) => re.test(d.name))?.[0] || "Other";

// Figures worked out from two of a file's: their sum, a count of the same total.
const DERIVED = [{ name: "commute_active", sum: ["commute_walk", "commute_bike"], of: "commute_total", label: "walk or bike to work", group: "Getting to work" }];
const withDerived = (described) => {
  const has = new Set(described.map((d) => d.name));
  return [...described, ...DERIVED.filter((x) => x.sum.every((n) => has.has(n)) && has.has(x.of)).map(({ name, of, label, group }) => ({ name, kind: "count", of, label, group }))];
};
const addDerived = (p) => {
  for (const x of DERIVED) if (x.sum.every((n) => n in p)) p[x.name] = x.sum.every((n) => Number.isFinite(p[n])) ? x.sum.reduce((a, n) => a + p[n], 0) : null;
  return p;
};

/**
 * Fields for a census file's described fields (manifest.json): a number field
 * each that's worth colouring by. A count of a total is a percentage of it;
 * totals are left out (they're what percentages are of); density is
 * worked out from population and land area.
 */
export function censusFields(given) {
  const described = withDerived(given);
  const out = {};
  const has = new Set(described.map((d) => d.name));
  for (const d of described) {
    const base = { type: "number", popup: false, why: "Statistics Canada, 2021 Census" };
    if (d.kind === "count" && d.of && has.has(d.of)) {
      // adds: what to sum over areas for the figure over all of them.
      out[d.name] = { ...base, label: `% ${d.label}`, unit: "%", colorBy: `% ${d.label}`, adds: { count: d.name, of: d.of },
        value: (p) => (Number.isFinite(p[d.name]) && p[d.of] > 0 ? round1((100 * p[d.name]) / p[d.of]) : null) };
    } else if (d.kind === "count") {
      // A count by point (blocks) may be drawn as a heatmap of it, so many per km².
      out[d.name] = { ...base, label: d.label, colorBy: d.label, adds: { count: d.name }, heat: { label: d.name === "pop" ? "people per km²" : `${d.label} per km²` }, value: (p) => (Number.isFinite(p[d.name]) ? p[d.name] : null) };
    } else if (d.kind === "median" || d.kind === "average" || d.kind === "pct") {
      const money = /\$/.test(d.label);
      // A percentage of a total: weighted by it over areas. Medians and averages: per area only.
      const weighted = d.kind === "pct" && d.of && has.has(d.of) ? { weightedBy: d.of } : {};
      out[d.name] = { ...base, label: plainLabel(d.label), colorBy: plainLabel(d.label), ...weighted, ...(money ? { format: dollars } : d.kind === "pct" ? { unit: "%" } : {}),
        value: (p) => (Number.isFinite(p[d.name]) ? p[d.name] : null) };
    }
  }
  if (has.has("pop") && has.has("land_km2")) {
    out.density = { type: "number", popup: "top", why: "population ÷ land area, Statistics Canada, 2021 Census", label: "people per km²", colorBy: "population density", adds: { count: "pop", of: "land_km2", per: 1 },
      value: (p) => (Number.isFinite(p.pop) && p.land_km2 > 0 ? Math.round(p.pop / p.land_km2) : null) };
  }
  if (out.pop) out.pop.popup = "top";
  // Each in its topic, the topics in order (the "colour by" list's headings).
  for (const [name, f] of Object.entries(out)) f.group = groupOf(described.find((d) => d.name === name) || { name });
  const rank = (g) => (ORDER.includes(g) ? ORDER.indexOf(g) : ORDER.length);
  const sorted = Object.fromEntries(Object.entries(out).sort(([, a], [, b]) => rank(a.group) - rank(b.group)));
  // Every area has one; not among the described figures.
  sorted.csd = { label: "municipality", popup: "top", why: "where most of its people live (Statistics Canada)", value: (p) => p.csd };
  return sorted;
}

const sum = (features, k) => features.reduce((a, f) => a + (Number.isFinite(f.properties[k]) ? f.properties[k] : 0), 0);
const NUM = new Intl.NumberFormat("en");
const plural = (n, word) => `${NUM.format(n)} ${word}${n === 1 ? "" : "s"}`;

/**
 * The layer's areas as drawn, added up: people and households, and the
 * figure it's coloured by over all of them where it adds up (a count of a
 * total, a percentage weighted by its total, density); a median or average
 * only per area, so its range. Areas whose figure StatCan withheld are left out of it.
 */
export function censusSummary(features, { layer, colorBy }) {
  if (!features.length) return [];
  const level = LEVELS[layer?.source?.level] || "area";
  const lines = [];
  const people = [sum(features, "pop") && `${NUM.format(sum(features, "pop"))} people`, sum(features, "households") && `${NUM.format(sum(features, "households"))} households`].filter(Boolean);
  if (people.length) lines.push({ text: people.join(" · "), why: `added up over the ${plural(features.length, level)} drawn: those a good part in the area, whole` });
  const f = colorBy;
  if (f?.type === "number") {
    const val = (x) => f.value?.(x.properties) ?? x.properties[f.prop];
    const have = features.filter((x) => Number.isFinite(val(x)));
    const left = features.length - have.length;
    const withheld = left ? `; ${plural(left, level)} without it (withheld by Statistics Canada) left out` : "";
    const shown = (v) => (f.format ? f.format(v) : `${NUM.format(Math.round(v * 10) / 10)}${f.unit || ""}`);
    if (f.adds?.of) {
      const ok = have.filter((x) => Number.isFinite(x.properties[f.adds.count]) && x.properties[f.adds.of] > 0);
      const of = sum(ok, f.adds.of);
      if (of > 0) {
        const v = f.adds.per ? Math.round(sum(ok, f.adds.count) / of / f.adds.per) : (100 * sum(ok, f.adds.count)) / of;
        lines.push({ text: `${shown(v)} ${f.adds.per ? f.label : f.label.replace(/^% /, "")} overall`, why: `${f.adds.per ? "total over total" : "the counts added up, over their totals added up"}, over the ${plural(ok.length, level)} drawn${withheld}` });
      }
    } else if (f.weightedBy) {
      const ok = have.filter((x) => x.properties[f.weightedBy] > 0);
      const w = sum(ok, f.weightedBy);
      if (w > 0) lines.push({ text: `${shown(ok.reduce((a, x) => a + val(x) * x.properties[f.weightedBy], 0) / w)} ${f.label} overall`, why: `each ${level}'s figure weighted by its ${f.weightedBy.replace(/_/g, " ")}${withheld}` });
    } else if (f.adds?.count) {
      lines.push({ text: `${NUM.format(sum(have, f.adds.count))} ${f.label} in all`, why: `added up over the ${plural(have.length, level)} drawn${withheld}` });
    } else if (have.length) {
      const vs = have.map(val).sort((a, b) => a - b);
      lines.push({ text: `${f.label}: ${shown(vs[0])} to ${shown(vs.at(-1))} by ${level}`, why: `a median or average for each ${level}: they don't add up to one for the area${withheld}` });
    }
  }
  return lines;
}

const fieldsOfLayer = (layer) => {
  const { year = 2021, level } = layer?.source || {};
  const m = known.get(year);
  const file = m?.files?.[fileFor(year, level)];
  return file ? censusFields(file.fields || []) : {};
};

/**
 * A block read as its outline, as a block's point is: its people spread over
 * its shape, a MultiPoint (js/core/scatter.js; a heatmap weighs each of its
 * points by its share). A block with nobody: null, as the points file has none.
 */
export function spreadBlock(f, n = 0) {
  const { lon, lat, land_km2, ...props } = f.properties || {};
  if (!(props.pop > 0)) return null;
  const id = props.id ?? `points${n}`;
  const fallback = Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
  const coordinates = scatter(f.geometry, { seed: seedOf(id), fallback });
  return { type: "Feature", geometry: { type: "MultiPoint", coordinates }, properties: addDerived({ "@type": "census", "@id": id, level: "points", ...props }) };
}

export default {
  id: "census",
  name: "Statistics Canada census",
  appliesTo: () => false, // only to its own layers
  // Areas shaded by a figure; blocks' points, a heatmap of people.
  defaultStyle: (layer) => (layer?.source?.level === "points" ? { heat: "census.pop", shade: false } : { shade: true, heat: "" }),
  nameOf: (p) => (p.id ? `${LEVELS[p.level] ? LEVELS[p.level][0].toUpperCase() + LEVELS[p.level].slice(1) : "Area"} ${String(p.id).replace(/^\d{4}S\d{4}/, "")}` : null),
  fields: (ctx) => fieldsOfLayer(ctx?.layer),
  async features({ bbox, layer, signal }) {
    const { year = 2021, level } = layer.source;
    if (!LEVELS[level]) throw new Error(`census: no "${level}" level (${Object.keys(LEVELS).join(", ")})`);
    known.set(year, await loadManifest(year));
    const [minX, minY, maxX, maxY] = bbox;
    const { deserialize } = await fgb();
    const out = [];
    if (level === "points" && boxKm2(bbox) <= OUTLINES_KM2) {
      for await (const f of deserialize(`${dir(year)}/census-${year}-db.fgb`, { rect: { minX, minY, maxX, maxY }, signal })) {
        const b = spreadBlock(f, out.length);
        if (b) out.push(b);
      }
      return out;
    }
    for await (const f of deserialize(`${dir(year)}/${fileFor(year, level)}`, { rect: { minX, minY, maxX, maxY }, signal })) {
      out.push({ type: "Feature", geometry: f.geometry, properties: addDerived({ "@type": "census", "@id": f.properties.id ?? `${level}${out.length}`, level, ...f.properties }) });
    }
    return out;
  },
  async enrich() {},
  // Chat words: what people say for a figure, and each figure's own label
  // (of two words or more: single words like "black" or "chinese" mean other things).
  figures() {
    const out = Object.entries(SAID).flatMap(([field, ws]) => ws.map((words) => ({ words, field, ...(PREFER[field] ? { source: PREFER[field] } : {}) })));
    const m = [...known.values()][0];
    for (const d of withDerived(m?.files?.[fileFor(2021, "ct")]?.fields || [])) {
      if (d.kind === "total") continue;
      const words = asWords(d.label);
      if (words.split(" ").length >= 2 && !out.some((x) => x.words === words)) out.push({ words, field: d.name });
    }
    return out;
  },
  figureLevels: [
    { words: "census tract", source: { level: "ct" } }, { words: "tract", source: { level: "ct" } }, { words: "ct", source: { level: "ct" } },
    { words: "neighbourhood", source: { level: "da" } }, { words: "neighborhood", source: { level: "da" } }, { words: "dissemination area", source: { level: "da" } }, { words: "da", source: { level: "da" } },
    { words: "block", source: { level: "points" } }, { words: "city block", source: { level: "points" } }, { words: "dissemination block", source: { level: "points" } },
  ],
  // For a layer's label ("renters by census tract"); dissemination areas, the usual, go without saying.
  sourceName: (s) => (s.level === "da" ? "" : LEVELS[s.level] || ""),
  // Dissemination areas ("neighbourhoods"), the finest areas with every figure; tracts if a manifest read says they're not out.
  defaultSource: () => ({ level: known.get(2021)?.files && !known.get(2021).files[fileFor(2021, "da")] ? "ct" : "da", year: 2021 }),
  // Blocks as areas: their points (too many to draw as areas). Levels not
  // out (dissemination areas, until published): census tracts, said.
  resolveSource(asked) {
    const source = asked.level === "db" ? { ...asked, level: "points" } : asked;
    const files = known.get(source.year ?? 2021)?.files;
    // (Before its manifest is read, every level is taken to be out, as they all are for 2021.)
    const has = (l) => LEVELS[l] && (files ? files[fileFor(source.year ?? 2021, l)] : true);
    if (has(source.level)) return { source };
    return { source: { ...source, level: "ct" }, note: `by census tract: ${LEVELS[source.level] || source.level}s aren't published yet` };
  },
  summary: censusSummary,
  // The levels with a file for the layer's year (as far as the manifest's been read).
  // Areas to shade by: tracts or dissemination areas. Not blocks, which are
  // points for a heatmap, another kind of layer (none for a blocks layer).
  sourceChoices(layer) {
    const year = layer.source.year ?? 2021;
    const files = known.get(year)?.files || {};
    if (!AREAS.includes(layer.source.level)) return [];
    const levels = AREAS.filter((l) => files[fileFor(year, l)] || l === layer.source.level);
    return [{ key: "level", label: "areas", choices: levels.map((l) => ({ value: l, label: `${LEVELS[l]}s` })) }];
  },
  emptyNote: (layer) => (layer.source.level === "ct" ? "no census tracts here: Statistics Canada has them only for cities and their suburbs (census metropolitan areas and larger agglomerations)." : `no ${LEVELS[layer.source.level] || "census area"}s here.`),
  credit(features) {
    if (!features.some((f) => f.properties?.["@type"] === "census")) return [];
    const m = [...known.values()][0];
    return [{ group: "Census", name: `${m?.credit || "Statistics Canada, 2021 Census"} (Open Government Licence – Canada)`, url: m?.licence_url || "https://open.canada.ca/en/open-government-licence-canada" }];
  },
};
