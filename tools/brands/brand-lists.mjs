// Brands whose shops of one kind are really another, by how mappers tag
// each brand's other shops, country by country (tools/brands/brand-stats.tsv,
// from tools/brands/scan.mjs). Rather than pick brands by hand.
//
// Groceries (issue #7): in France or the UK the grocery in a ski town or a
// city street is often tagged shop=convenience (a Sherpa, a Casino Shop, a
// Tesco Express), but so are 7-Elevens and petrol-station shops.
// Pharmacies: about half of US Walgreens and CVS are tagged shop=chemist,
// but so are Germany's drugstores, Rossmann and dm, which aren't pharmacies.
//
// A brand's shops of the `candidate` kind count as the `target` kind when
//   A. mappers often call it the target: in some country it has 20 or more
//      shops of the two kinds, and 25% or more of them are tagged the target
//      (Sherpa, Spar, Coop; Walgreens, CVS, Boots);
//   B. it's a target chain's small format: its name starts with (or ends
//      with) the name of a brand that's the target (80% or more of 30 or
//      more shops) in the same country (Casino Shop, Carrefour City, Tesco
//      Express, REWE To Go).
//
// Only brands with a brand:wikidata, so a layer can match them. A curated
// concept names a list as "@name" (tools/curated.json, tools/build-catalog.mjs).
// 7-Eleven, Circle K, Rossmann and dm have no shop tagged the target
// anywhere, so they stay out.
//
//   node tools/brands/brand-lists.mjs [@name]    lists the brands and why

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const STATS = fileURLToPath(new URL("./brand-stats.tsv", import.meta.url));
export const RULES = { minShops: 20, minShare: 0.25, chainShops: 30, chainShare: 0.8, minFormat: 10 };
export const LISTS = {
  "@grocery-brands": { target: "shop=supermarket", candidate: "shop=convenience" },
  "@pharmacy-brands": { target: "amenity=pharmacy", candidate: "shop=chemist" },
};

/** brand-stats.tsv → rows { country, tag, brand, label, n } */
export function readStats(text = readFileSync(STATS, "utf8")) {
  const [head, ...lines] = text.trim().split("\n");
  const cols = head.split("\t");
  return lines.map((line) => {
    const r = Object.fromEntries(line.split("\t").map((v, i) => [cols[i], v]));
    return { ...r, n: Number(r.n) };
  });
}

const norm = (s) => s.toLowerCase().replace(/^(le|la|les|l'|the)\s*/, "").trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every brand that qualifies, once per country it qualifies in:
// [{ qid, label, rule: "A"|"B", country, target, candidate, chain? }]
// (target, candidate: its shops of each kind there).
function qualifying(rows, { target, candidate }, rules) {
  // country → qid → { label, S, C }
  const byCountry = new Map();
  for (const r of rows) {
    if (!/^Q\d+$/.test(r.brand)) continue;
    if (r.tag !== target && r.tag !== candidate) continue;
    if (!byCountry.has(r.country)) byCountry.set(r.country, new Map());
    const m = byCountry.get(r.country);
    if (!m.has(r.brand)) m.set(r.brand, { label: r.label, S: 0, C: 0 });
    const b = m.get(r.brand);
    if (r.tag === target) b.S += r.n;
    else b.C += r.n;
    if (!b.label) b.label = r.label;
  }
  const out = [];
  for (const [country, brands] of byCountry) {
    const chains = [...brands.values()]
      .filter((b) => b.S >= rules.chainShops && b.S / (b.S + b.C) >= rules.chainShare && norm(b.label).length >= 3)
      .map((b) => ({ name: norm(b.label), label: b.label }));
    for (const [qid, b] of brands) {
      if (!b.C) continue;
      const share = b.S / (b.S + b.C);
      const base = { qid, label: b.label, country, target: b.S, candidate: b.C };
      if (b.S + b.C >= rules.minShops && share >= rules.minShare) { out.push({ ...base, rule: "A" }); continue; }
      if (b.C < rules.minFormat) continue;
      const name = norm(b.label);
      const chain = chains.find((c) => c.name !== name && (new RegExp(`^${escape(c.name)}\\b`).test(name) || name.endsWith(" " + c.name)));
      if (chain) out.push({ ...base, rule: "B", chain: chain.label });
    }
  }
  return out;
}

const byQid = (a, b) => Number(a.slice(1)) - Number(b.slice(1));

/**
 * The brands, worldwide: [{ qid, label, rule: "A"|"B", country, target,
 * candidate, chain? }], each once (the country where it qualified with the
 * most candidate shops).
 */
export function brandList(rows, kinds, rules = RULES) {
  const found = new Map();
  for (const x of qualifying(rows, kinds, rules)) {
    const had = found.get(x.qid);
    if (!had || x.candidate > had.candidate) found.set(x.qid, x);
  }
  return [...found.values()].sort((a, b) => b.candidate - a.candidate);
}

/**
 * The brands per country, where they qualify: { "FR": [qid, …], … }, by ISO
 * 3166-1 code (tools/brands/countries.mjs), qids in order. Shops in no
 * country ("??") count only in the worldwide list.
 */
export function brandListsByCountry(rows, kinds = LISTS["@grocery-brands"], rules = RULES) {
  return Object.fromEntries(Object.entries(brandDetailsByCountry(rows, kinds, rules)).map(([c, brands]) => [c, brands.map((b) => b.qid)]));
}

/**
 * The same, with why each brand is in it: { "FR": [{ qid, label, rule,
 * target, candidate, chain? }, …], … } (its shops there tagged each kind),
 * for the blog's table of them (blog/brand-lists.js).
 */
export function brandDetailsByCountry(rows, kinds = LISTS["@grocery-brands"], rules = RULES) {
  const out = {};
  for (const x of qualifying(rows, kinds, rules)) {
    if (!/^[A-Z]{2}$/.test(x.country)) continue;
    const { country: _, ...b } = x;
    if (!(out[x.country] ||= []).some((y) => y.qid === b.qid)) out[x.country].push(b);
  }
  return Object.fromEntries(Object.keys(out).sort().map((c) => [c, out[c].sort((a, b) => byQid(a.qid, b.qid))]));
}

/** The convenience-store brands that are grocers. */
export const groceryBrands = (rows, rules) => brandList(rows, LISTS["@grocery-brands"], rules);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = readStats();
  for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(LISTS)) {
    const { target, candidate } = LISTS[name];
    const list = brandList(rows, LISTS[name]);
    console.log(`${name}: ${candidate} counted as ${target}`);
    for (const b of list) {
      const why = b.rule === "A" ? `${b.target} of ${b.target + b.candidate} tagged ${target}` : `${b.candidate} shops, a format of ${b.chain}`;
      console.log(`  ${b.qid}\t${b.country}\t${b.rule}\t${b.label}\t${why}`);
    }
    console.log(`  ${list.length} brands`);
  }
}
