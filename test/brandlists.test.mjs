// Brand lists from data (tools/brands/brand-lists.mjs): grocers, pharmacies.

import { test } from "node:test";
import assert from "node:assert/strict";
import { groceryBrands, brandList, readStats, LISTS } from "../tools/brands/brand-lists.mjs";

const rows = (country, list) => list.flatMap(([brand, label, S, C]) => [
  { country, tag: "shop=supermarket", brand, label, n: S },
  { country, tag: "shop=convenience", brand, label, n: C },
]);
const qids = (rs) => groceryBrands(rs).map((b) => b.qid).sort();

test("A: a brand mappers often tag as a supermarket", () => {
  const rs = rows("FR", [["Q1", "Sherpa", 48, 30], ["Q2", "Vival", 20, 1153], ["Q3", "Tiny", 3, 4]]);
  assert.deepEqual(qids(rs), ["Q1"], "Vival is under 25%; Tiny has too few shops");
});

test("B: a supermarket chain's small format, in the same country", () => {
  const rs = [
    ...rows("FR", [["Q10", "Casino", 98, 2], ["Q11", "Casino Shop", 2, 188], ["Q12", "Le Petit Casino", 2, 277], ["Q13", "Casinoland", 0, 50]]),
    ...rows("GB", [["Q20", "Tesco", 529, 75], ["Q21", "Casino Express", 0, 40]]),
  ];
  assert.deepEqual(qids(rs), ["Q10", "Q11", "Q12", "Q20"], "the chains' own few too (A); Casinoland isn't Casino; nor is Casino in the UK a chain");
  assert.equal(groceryBrands(rs).find((b) => b.qid === "Q11").chain, "Casino");
});

test("convenience chains stay out; only brands with a wikidata id", () => {
  const rs = rows("CA", [["Q259340", "7-Eleven", 0, 403], ["Q3268010", "Circle K", 0, 722], ["b:co-op", "Co-op", 20, 35]]);
  assert.deepEqual(qids(rs), []);
});

test("the committed statistics: Châtel's grocers in, North American chains out", () => {
  const list = qids(readStats());
  for (const q of ["Q3481967", "Q89029601", "Q98456772", "Q2940187"]) assert.ok(list.includes(q), q);
  for (const q of ["Q259340", "Q3268010", "Q2836957", "Q1208279"]) assert.ok(!list.includes(q), q);
});

test("pharmacies: chemists of brands often tagged pharmacy; drugstores stay out", () => {
  const list = brandList(readStats(), LISTS["@pharmacy-brands"]).map((b) => b.qid);
  for (const q of ["Q1591889", "Q2078880", "Q6123139", "Q1820137"]) assert.ok(list.includes(q), q); // Walgreens, CVS, Boots, Shoppers
  for (const q of ["Q316004", "Q266572"]) assert.ok(!list.includes(q), q); // Rossmann, dm
});

test("per country: a brand counts only where it qualifies; shops in no country count only worldwide", async () => {
  const { brandListsByCountry } = await import("../tools/brands/brand-lists.mjs");
  const rs = [
    ...rows("FR", [["Q1", "Sherpa", 48, 30], ["Q10", "Casino", 98, 2], ["Q11", "Casino Shop", 2, 188], ["Q7", "Spar", 40, 43]]),
    ...rows("GB", [["Q7", "Spar", 30, 170], ["Q20", "Tesco", 529, 75], ["Q21", "Tesco Express", 0, 900]]),
    ...rows("??", [["Q30", "Offshore", 30, 30]]),
  ];
  assert.deepEqual(brandListsByCountry(rs), { FR: ["Q1", "Q7", "Q10", "Q11"], GB: ["Q20", "Q21"] });
  assert.deepEqual(qids(rs), ["Q1", "Q10", "Q11", "Q20", "Q21", "Q30", "Q7"], "worldwide: all of them, Spar too");
});

test("countries: administrative boundaries with an ISO 3166-1 code, not land masses or the EU", async () => {
  const { isoCode } = await import("../tools/brands/countries.mjs");
  assert.equal(isoCode({ boundary: "administrative", admin_level: "2", "ISO3166-1:alpha2": "FR" }), "FR");
  assert.equal(isoCode({ boundary: "administrative", admin_level: "3", "ISO3166-1": "RE" }), "RE");
  assert.equal(isoCode({ boundary: "land_area", "ISO3166-1": "GG" }), null);
  assert.equal(isoCode({ type: "multipolygon", "ISO3166-1": "EU" }), null);
  assert.equal(isoCode({ boundary: "administrative", "ISO3166-1": "001" }), null);
});

test("the blog's details file has the same lists as the app's, with each brand's name and shops", async () => {
  const { readFileSync } = await import("node:fs");
  const lists = JSON.parse(readFileSync(new URL("../data/brand-lists.json", import.meta.url), "utf8"));
  const details = JSON.parse(readFileSync(new URL("../data/brand-lists-details.json", import.meta.url), "utf8"));
  for (const name of ["@grocery-brands", "@pharmacy-brands"]) {
    const qids = Object.fromEntries(Object.entries(details[name].countries).map(([c, bs]) => [c, bs.map((b) => b.qid)]));
    assert.deepEqual(qids, lists[name], name);
    for (const bs of Object.values(details[name].countries)) for (const b of bs) assert.ok(b.label && b.candidate > 0 && /^[AB]$/.test(b.rule), JSON.stringify(b));
  }
  const casino = details["@grocery-brands"].countries.FR.find((b) => b.label === "Casino Shop" && b.rule === "B");
  assert.equal(casino.chain, "Casino");
});
