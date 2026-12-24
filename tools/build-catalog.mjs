// Builds data/catalog.json: a compact list of "concepts" (OSM tag combinations with
// human names and search terms) used to map a user's phrase to OSM tag filters.
//
// Sources:
//   - iD editor presets (@openstreetmap/id-tagging-schema), English names + terms
//   - a small curated list of map-making concepts iD doesn't model well
//     (admin levels, "transit routes", "water", etc.); "over" lists names a
//     curated concept takes from an iD preset ("neighbourhoods"); "not" lists
//     tag patterns whose features it leaves out (trails: not the sidewalks,
//     nor mountain-bike trails; null: the tag is absent, "*": it is there);
//     "also" lists other tag patterns whose features it takes in too, and
//     an iD preset for one of them is left out as the same thing
//     (groceries: markets, amenity=marketplace; bike lanes: painted ones,
//     cycleway=lane on the road; coffee shops: Dunkin', amenity=fast_food with
//     "~coffee_shop" in its cuisine list); a value "@grocery-brands" names a
//     list of brands built from data (tools/brands/brand-lists.mjs:
//     convenience stores that are grocers, chemists that are pharmacies),
//     kept by name in the catalog and filled in when a layer is fetched, with
//     the brands of the map's countries (js/map/core/brands.js, issue #7)
//
// Also writes data/brand-lists.json: { countries: { "r2202162": "FR", … },
// "@grocery-brands": { "FR": [qid, …], … }, … }: the boundaries with an
// ISO 3166-1 code (tools/brands/countries.tsv), and each list per country;
// and data/brand-lists-details.json, the same lists with each brand's name
// and shop counts, for the blog's table of them (blog/brand-lists.js).
//
// Run: node tools/build-catalog.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { brandListsByCountry, brandDetailsByCountry, readStats, LISTS } from "./brands/brand-lists.mjs";

const require = createRequire(import.meta.url);
const presets = require("@openstreetmap/id-tagging-schema/dist/presets.json");
const en = require("@openstreetmap/id-tagging-schema/dist/translations/en.json").en.presets.presets;

const curated = JSON.parse(readFileSync(new URL("./curated.json", import.meta.url), "utf8"));
// Lists built from data, named in curated.json by "@name".
const stats = readStats();
const lists = Object.fromEntries(Object.entries(LISTS).map(([name, kinds]) => [name, brandListsByCountry(stats, kinds)]));
for (const c of curated) for (const p of c.also || []) for (const v of Object.values(p)) {
  if (typeof v === "string" && v.startsWith("@") && !lists[v]) throw new Error(`${c.id}: no list ${v}`);
}
const countries = Object.fromEntries(readFileSync(new URL("./brands/countries.tsv", import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => l.split("\t")));

const out = [];
const seen = new Set();

for (const c of curated) {
  out.push({ id: c.id, name: c.name, terms: c.terms || [], tags: c.tags, geom: c.geom, prio: 1, ...(c.over ? { over: c.over } : {}), ...(c.not ? { not: c.not } : {}), ...(c.also ? { also: c.also } : {}), ...(c.all ? { all: c.all } : {}), ...(c.color ? { color: c.color } : {}) });
  // A preset with the same tags, or tags it takes in too, is this concept
  // already: leave it out ("Reservoir" twice, natural=water and landuse).
  for (const t of [c.tags, ...(c.also || [])]) seen.add(JSON.stringify(t));
}

for (const [id, p] of Object.entries(presets)) {
  // note: include searchable:false presets too (e.g. amenity=school is hidden in iD in favour of a generic one)
  if (!p.tags || !Object.keys(p.tags).length) continue;
  // skip pure-address / unhelpful generic presets
  if (id.startsWith("address") || id === "point" || id === "line" || id === "area" || id === "relation") continue;
  // generic key-only presets ("amenity=*", "highway=*") are too broad to be useful targets
  if (Object.values(p.tags).every((v) => v === "*")) continue;
  const t = en[id];
  if (!t || !t.name) continue;
  const key = JSON.stringify(p.tags);
  if (seen.has(key)) continue;
  seen.add(key);
  const rawTerms = Array.isArray(t.terms) ? t.terms : String(t.terms || "").split(",");
  const aliases = Array.isArray(t.aliases) ? t.aliases : String(t.aliases || "").split("\n");
  const terms = rawTerms.concat(aliases).map((s) => String(s).trim()).filter(Boolean);
  out.push({
    id,
    name: t.name,
    terms,
    tags: p.tags,
    geom: p.geometry || [],
  });
}

mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
writeFileSync(new URL("../data/catalog.json", import.meta.url), JSON.stringify(out));
writeFileSync(new URL("../data/brand-lists.json", import.meta.url), JSON.stringify({ countries, ...lists }) + "\n");
// Why each brand is in its lists, for the blog (blog/brand-lists.js): its
// name, and its shops in the country tagged each kind.
const details = Object.fromEntries(Object.entries(LISTS).map(([name, kinds]) => [name, { ...kinds, countries: brandDetailsByCountry(stats, kinds) }]));
writeFileSync(new URL("../data/brand-lists-details.json", import.meta.url), JSON.stringify(details) + "\n");
console.log(`wrote ${out.length} concepts`);
