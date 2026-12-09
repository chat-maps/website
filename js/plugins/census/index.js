// Statistics Canada census figures by area: a layer's source (its features
// aren't in OpenStreetMap). The files (built by tools/census/ on the
// claude/census-data branch) are FlatGeobuf, read for the map's box only, one
// per year and level; manifest.json describes every file's fields, and the
// fields here are made from it, not listed by hand.
//
// A census layer: source { plugin: "census", level: "ct", year: 2021 }.
// Levels: "ct" census tracts (cities only), "da" dissemination areas (when
// published). Blocks ("db") wait for heatmaps: too many to draw as areas.

const BASE = "https://chat-maps-r2.cldellow.com/census";
const VERSION = "v1";
export const LEVELS = { ct: "census tract", da: "dissemination area" };
const fileFor = (year, level) => `census-${year}-${level}.fgb`;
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
const dollars = (v) => (Math.abs(v) >= 1e6 ? `$${DIGITS.format(v / 1e6)}M` : Math.abs(v) >= 1e4 ? `$${DIGITS.format(v / 1e3)}k` : `$${DIGITS.format(v)}`);
// "median household income (2020, $)" → "median household income (2020)": the unit shows in the number.
const plainLabel = (label) => label.replace(/,\s*(\$|%)\)/, ")").replace(/\s*\((\$|%)\)/, "");

/**
 * Fields for a census file's described fields (manifest.json): a number field
 * each that's worth colouring by. A count of a total is a percentage of it;
 * totals are left out (they're what percentages are of); density is
 * worked out from population and land area.
 */
export function censusFields(described) {
  const out = {};
  const has = new Set(described.map((d) => d.name));
  for (const d of described) {
    const base = { type: "number", popup: false, why: "Statistics Canada, 2021 Census" };
    if (d.kind === "count" && d.of && has.has(d.of)) {
      out[d.name] = { ...base, label: `% ${d.label}`, unit: "%", colorBy: `% ${d.label}`,
        value: (p) => (Number.isFinite(p[d.name]) && p[d.of] > 0 ? round1((100 * p[d.name]) / p[d.of]) : null) };
    } else if (d.kind === "count") {
      out[d.name] = { ...base, label: d.label, colorBy: d.label, value: (p) => (Number.isFinite(p[d.name]) ? p[d.name] : null) };
    } else if (d.kind === "median" || d.kind === "average" || d.kind === "pct") {
      const money = /\$/.test(d.label);
      out[d.name] = { ...base, label: plainLabel(d.label), colorBy: plainLabel(d.label), ...(money ? { format: dollars } : d.kind === "pct" ? { unit: "%" } : {}),
        value: (p) => (Number.isFinite(p[d.name]) ? p[d.name] : null) };
    }
  }
  if (has.has("pop") && has.has("land_km2")) {
    out.density = { type: "number", popup: "top", why: "population ÷ land area, Statistics Canada, 2021 Census", label: "people per km²", colorBy: "population density",
      value: (p) => (Number.isFinite(p.pop) && p.land_km2 > 0 ? Math.round(p.pop / p.land_km2) : null) };
  }
  if (out.pop) out.pop.popup = "top";
  return out;
}

const fieldsOfLayer = (layer) => {
  const { year = 2021, level } = layer?.source || {};
  const m = known.get(year);
  const file = m?.files?.[fileFor(year, level)];
  return file ? censusFields(file.fields || []) : {};
};

export default {
  id: "census",
  name: "Statistics Canada census",
  appliesTo: () => false, // only to its own layers
  defaultStyle: { shade: true },
  nameOf: (p) => (p.id ? `${LEVELS[p.level] ? LEVELS[p.level][0].toUpperCase() + LEVELS[p.level].slice(1) : "Area"} ${String(p.id).replace(/^\d{4}S\d{4}/, "")}` : null),
  fields: (ctx) => fieldsOfLayer(ctx?.layer),
  async features({ bbox, layer, signal }) {
    const { year = 2021, level } = layer.source;
    if (!LEVELS[level]) throw new Error(`census: no "${level}" level (${Object.keys(LEVELS).join(", ")})`);
    known.set(year, await loadManifest(year));
    const [minX, minY, maxX, maxY] = bbox;
    const { deserialize } = await fgb();
    const out = [];
    for await (const f of deserialize(`${dir(year)}/${fileFor(year, level)}`, { rect: { minX, minY, maxX, maxY }, signal })) {
      out.push({ type: "Feature", geometry: f.geometry, properties: { "@type": "census", "@id": f.properties.id, ...f.properties } });
    }
    return out;
  },
  async enrich() {},
  credit(features) {
    if (!features.some((f) => f.properties?.["@type"] === "census")) return [];
    const m = [...known.values()][0];
    return [{ group: "Census", name: `${m?.credit || "Statistics Canada, 2021 Census"} (Open Government Licence – Canada)`, url: m?.licence_url || "https://open.canada.ca/en/open-government-licence-canada" }];
  },
};
