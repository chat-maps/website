// Brand lists per country (issue #7): a layer's "@grocery-brands" becomes
// the brands of the map's countries (js/core/brands.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { countryOf, withBrands, namesBrands } from "../js/core/brands.js";
import { mapCountries } from "../js/core/data.js";
import { layerFilter } from "../js/core/filters.js";
import { parentsOf } from "../js/core/boundaries.js";
import { boundaryFiles } from "./boundaryfiles.mjs";

const lists = {
  countries: { r2202162: "FR", r1785276: "RE", r51701: "CH" },
  "@grocery-brands": { "*": ["Q1", "Q2", "Q3", "Q4"], FR: ["Q1", "Q2"], CH: ["Q2", "Q3"], RE: ["Q4"] },
};
const groceries = { tags: { shop: "supermarket" }, also: [{ amenity: "marketplace" }, { shop: "convenience", "brand:wikidata": "@grocery-brands" }] };

test("a place's country: the nearest of itself and its parents with a code (Réunion, not France)", () => {
  assert.equal(countryOf("r192468", ["r2470060", "r77601", "r1785276", "r2202162"], lists.countries), "RE");
  assert.equal(countryOf("r104981", ["r7407", "r3792877", "r1403916", "r2202162"], lists.countries), "FR");
  assert.equal(countryOf("r2202162", [], lists.countries), "FR", "France itself");
  assert.equal(countryOf("r1", ["r2"], lists.countries), null);
});

test("a layer's list becomes its countries' brands: one, several, or the world's", () => {
  assert.ok(namesBrands(groceries));
  assert.deepEqual(withBrands(groceries, ["FR"], lists).also, [{ amenity: "marketplace" }, { shop: "convenience", "brand:wikidata": ["Q1", "Q2"] }]);
  assert.deepEqual(withBrands(groceries, ["FR", "CH"], lists).also[1]["brand:wikidata"], ["Q1", "Q2", "Q3"]);
  assert.deepEqual(withBrands(groceries, null, lists).also[1]["brand:wikidata"], ["Q1", "Q2", "Q3", "Q4"]);
  assert.equal(groceries.also[1]["brand:wikidata"], "@grocery-brands", "the layer itself keeps the list's name");
});

test("no brands in the country, or no lists: the pattern goes, the rest stays", () => {
  assert.deepEqual(withBrands(groceries, ["JP"], lists).also, [{ amenity: "marketplace" }]);
  assert.deepEqual(withBrands(groceries, ["FR"], null).also, [{ amenity: "marketplace" }]);
  const only = { tags: { amenity: "pharmacy" }, also: [{ shop: "chemist", "brand:wikidata": "@pharmacy-brands" }] };
  assert.equal(withBrands(only, ["FR"], lists).also, undefined);
  const plain = { tags: { shop: "bakery" } };
  assert.equal(withBrands(plain, ["FR"], lists), plain);
});

// The boundary file from test/fixtures: Square (r1) and East (r4), inside Région (r3).
const { files } = boundaryFiles();
let asked = 0;
const served = async (url, opts = {}) => {
  asked++;
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const opts = { fetch: served, base: "http://brands/" };

test("a place's parents from the boundary file, read once", async () => {
  assert.deepEqual(await parentsOf("r1", opts), ["r3"]);
  const before = asked;
  assert.deepEqual(await parentsOf("r1", opts), ["r3"]);
  assert.equal(asked, before, "not read again");
  assert.deepEqual(await parentsOf("n5", opts), []);
});

test("the map's countries: its places' from their parents; a place known only as a point, or a map with no places, the one at its middle", async () => {
  const countries = { r3: "FR" };
  const asked = [];
  const at = async (pt) => (asked.push(pt), pt[0] > 100 ? null : "CH");
  const o = { ...opts, at };
  assert.deepEqual(await mapCountries([{ osm: "r1" }, { osm: "r4" }], countries, o), ["FR"]);
  assert.deepEqual(await mapCountries([{ osm: "r3" }], countries, o), ["FR"]);
  assert.deepEqual(asked, [], "places with parents need no lookup");
  assert.deepEqual(await mapCountries([{ osm: "r1" }, { osm: "n5", bbox: [6, 46, 7, 47] }], countries, o), ["FR", "CH"]);
  assert.deepEqual(asked.pop(), [6.5, 46.5]);
  assert.deepEqual(await mapCountries([], countries, { ...o, bbox: [6, 46, 8, 48] }), ["CH"], "no places: the map's box");
  assert.deepEqual(asked.pop(), [7, 47]);
  assert.equal(await mapCountries([], countries, { ...o, bbox: [150, 0, 152, 2] }), null, "the sea: the world's");
  assert.equal(await mapCountries([{ osm: "r1" }], null, o), null, "no lists");
});

test("the built lists: Sherpa is a grocer in France, not in the US; codes for France and Réunion", () => {
  const built = JSON.parse(readFileSync(new URL("../data/brand-lists.json", import.meta.url), "utf8"));
  assert.equal(built.countries.r2202162, "FR");
  assert.equal(built.countries.r1785276, "RE");
  const g = built["@grocery-brands"];
  assert.ok(g.FR.includes("Q3481967") && !g.US.includes("Q3481967"));
  assert.ok(g["*"].includes("Q3481967") && g["*"].includes("Q153417"), "the world's: Sherpa and Kroger");
  assert.ok(built["@pharmacy-brands"].CA.includes("Q1820137"), "Shoppers Drug Mart");
});

test("a layer by country: Sherpa in France, not in the US; Watsons a pharmacy in Malaysia, not in Taiwan", () => {
  const built = JSON.parse(readFileSync(new URL("../data/brand-lists.json", import.meta.url), "utf8"));
  const sherpa = { shop: "convenience", name: "Sherpa", "brand:wikidata": "Q3481967" };
  assert.ok(layerFilter(withBrands(groceries, ["FR"], built))(sherpa, "node"));
  assert.ok(!layerFilter(withBrands(groceries, ["US"], built))(sherpa, "node"));
  assert.ok(layerFilter(withBrands(groceries, null, built))(sherpa, "node"), "the world's");
  const pharmacies = { tags: { amenity: "pharmacy" }, also: [{ shop: "chemist", "brand:wikidata": "@pharmacy-brands" }] };
  const watsons = { shop: "chemist", name: "Watsons", "brand:wikidata": "Q7974785" };
  assert.ok(layerFilter(withBrands(pharmacies, ["MY"], built))(watsons, "node"));
  assert.ok(!layerFilter(withBrands(pharmacies, ["TW"], built))(watsons, "node"));
});
