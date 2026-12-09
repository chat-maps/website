// Which convenience-store brands are grocers (issue #7). In France or the UK
// the grocery in a ski town or a city street is often tagged
// shop=convenience (a Sherpa, a Casino Shop, a Tesco Express), but so are
// 7-Elevens and petrol-station shops. Rather than pick brands by hand, go by
// how mappers tag each brand's other shops, country by country
// (tools/brands/brand-stats.tsv, from tools/brands/scan.mjs):
//
//   A. mappers often call it a supermarket: in some country it has 20 or
//      more shops, and 25% or more of them are tagged shop=supermarket
//      (Sherpa, Spar, Coop, Co-op Food);
//   B. it's a supermarket chain's small format: its name starts with (or
//      ends with) the name of a brand that's a supermarket (80% or more of
//      30 or more shops) in the same country (Casino Shop, Carrefour City,
//      Tesco Express, REWE To Go).
//
// Only brands with a brand:wikidata, so the layer can match them. Their
// convenience stores join the "groceries" layer (tools/build-catalog.mjs).
// 7-Eleven, Circle K and Couche-Tard have no shop tagged supermarket
// anywhere, so they stay out.
//
//   node tools/brands/grocery-brands.mjs    lists the brands and why

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const STATS = fileURLToPath(new URL("./brand-stats.tsv", import.meta.url));
export const RULES = { minShops: 20, minShare: 0.25, chainShops: 30, chainShare: 0.8, minFormat: 10 };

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

/**
 * The grocer brands: [{ qid, label, rule: "A"|"B", country, supermarkets, convenience, chain? }],
 * by qid, each once (the country where it qualified with the most shops).
 */
export function groceryBrands(rows, rules = RULES) {
  // country → qid → { label, S, C }
  const byCountry = new Map();
  for (const r of rows) {
    if (!/^Q\d+$/.test(r.brand)) continue;
    if (r.tag !== "shop=supermarket" && r.tag !== "shop=convenience") continue;
    if (!byCountry.has(r.country)) byCountry.set(r.country, new Map());
    const m = byCountry.get(r.country);
    if (!m.has(r.brand)) m.set(r.brand, { label: r.label, S: 0, C: 0 });
    const b = m.get(r.brand);
    if (r.tag === "shop=supermarket") b.S += r.n;
    else b.C += r.n;
    if (!b.label) b.label = r.label;
  }
  const found = new Map();
  const add = (qid, x) => {
    const had = found.get(qid);
    if (!had || x.convenience > had.convenience) found.set(qid, x);
  };
  for (const [country, brands] of byCountry) {
    const chains = [...brands.values()]
      .filter((b) => b.S >= rules.chainShops && b.S / (b.S + b.C) >= rules.chainShare && norm(b.label).length >= 3)
      .map((b) => ({ name: norm(b.label), label: b.label }));
    for (const [qid, b] of brands) {
      if (!b.C) continue;
      const share = b.S / (b.S + b.C);
      const base = { qid, label: b.label, country, supermarkets: b.S, convenience: b.C };
      if (b.S + b.C >= rules.minShops && share >= rules.minShare) { add(qid, { ...base, rule: "A" }); continue; }
      if (b.C < rules.minFormat) continue;
      const name = norm(b.label);
      const chain = chains.find((c) => c.name !== name && (new RegExp(`^${escape(c.name)}\\b`).test(name) || name.endsWith(" " + c.name)));
      if (chain) add(qid, { ...base, rule: "B", chain: chain.label });
    }
  }
  return [...found.values()].sort((a, b) => b.convenience - a.convenience);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const list = groceryBrands(readStats());
  for (const b of list) {
    const why = b.rule === "A" ? `${b.supermarkets} of ${b.supermarkets + b.convenience} tagged supermarket` : `${b.convenience} shops, a format of ${b.chain}`;
    console.log(`${b.qid}\t${b.country}\t${b.rule}\t${b.label}\t${why}`);
  }
  console.log(`${list.length} brands`);
}
