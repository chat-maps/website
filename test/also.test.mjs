// Layers that take in other tag patterns too (layer.also): groceries with
// markets, bike lanes with the painted lanes on roads.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog, formatTags } from "../js/map/core/catalog.js";
import { emptySpec, applyActions, setConcept, setCustomTags, layerKey, describeLayer } from "../js/map/core/spec.js";
import { parseRequest } from "../js/map/core/parse.js";
import { layerFilter } from "../js/map/core/filters.js";
import { describeQuery } from "../js/map/core/data.js";
import { toDoc, fromDoc } from "../js/map/core/mapdoc.js";
import { withBrands } from "../js/map/core/brands.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
// Brand lists by country (issue #7); these tests use France's, Canada's and the US's.
const brandLists = JSON.parse(readFileSync(new URL("../data/brand-lists.json", import.meta.url), "utf8"));
const inCountries = (layer) => withBrands(layer, ["FR", "CA", "US"], brandLists);
const layerFor = (text) => {
  const spec = emptySpec();
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  return spec.layers[0];
};

test("groceries take in markets; bike lanes take in painted lanes on roads", () => {
  const g = layerFor("groceries");
  assert.deepEqual(g.also[0], { amenity: "marketplace" });
  const m = layerFilter(inCountries(g));
  assert.ok(m({ shop: "supermarket" }, "node"));
  assert.ok(m({ amenity: "marketplace", name: "Moss Street Market" }, "way"));
  assert.ok(!m({ shop: "convenience" }, "node"));
  // Convenience stores of grocer brands (tools/brands/brand-lists.mjs): Châtel's.
  assert.ok(m({ shop: "convenience", name: "Sherpa", "brand:wikidata": "Q3481967" }, "node"));
  assert.ok(m({ shop: "convenience", name: "Casino Shop", "brand:wikidata": "Q89029601" }, "node"));
  assert.ok(!m({ shop: "convenience", name: "7-Eleven", "brand:wikidata": "Q259340" }, "node"));
  assert.ok(!m({ shop: "convenience", name: "Circle K", "brand:wikidata": "Q3268010" }, "node"));
  assert.ok(!m({ amenity: "fuel", "brand:wikidata": "Q3481967" }, "node"), "only its shops");
  assert.ok(!m({ amenity: "cafe" }, "node"));

  const b = layerFor("bike lanes");
  const bm = layerFilter(b);
  assert.ok(bm({ highway: "cycleway" }, "way"));
  for (const k of ["cycleway", "cycleway:both", "cycleway:right", "cycleway:left"]) assert.ok(bm({ highway: "residential", [k]: "lane" }, "way"), k);
  assert.ok(bm({ highway: "secondary", "cycleway:right": "track" }, "way"));
  assert.ok(!bm({ highway: "residential", cycleway: "no" }, "way"));
  assert.ok(!bm({ highway: "residential", "cycleway:right": "separate" }, "way"), "drawn on its own as a cycleway");
  assert.ok(!bm({ highway: "residential" }, "way"));
});

test("one kind on its own takes in nothing else", () => {
  assert.equal(layerFor("supermarkets").also, undefined);
  assert.equal(layerFor("farmers markets").also, undefined);
});

test("`not` applies to the other patterns too", () => {
  const m = layerFilter({ tags: { shop: "supermarket" }, also: [{ amenity: "marketplace" }], not: [{ access: "private" }] });
  assert.ok(m({ amenity: "marketplace" }, "node"));
  assert.ok(!m({ amenity: "marketplace", access: "private" }, "node"));
});

test("said, told apart, saved and reloaded", () => {
  const g = layerFor("groceries");
  assert.match(describeLayer(g), /shop=supermarket\|greengrocer\|health_food or amenity=marketplace/);
  assert.match(describeQuery(g), /, or amenity=marketplace; shop=convenience brand:wikidata=@grocery-brands/);
  assert.match(describeQuery(inCountries(g)), /, or amenity=marketplace; shop=convenience brand:wikidata=Q\d+\|Q\d+\|Q\d+\|… \(\d+ values\)/);
  assert.equal(formatTags({ shop: "supermarket" }, 3, null, [{ amenity: "marketplace" }]), "shop=supermarket or amenity=marketplace");
  assert.notEqual(layerKey(g), layerKey({ tags: g.tags }), "not the same layer as one without markets");
  const spec = emptySpec();
  spec.layers.push(g);
  const back = fromDoc(JSON.parse(JSON.stringify(toDoc(spec))));
  assert.deepEqual(back.layers[0].also, g.also);
  // A broken pattern isn't loaded.
  const doc = toDoc(spec);
  doc.layers[0].also = [{ amenity: "marketplace" }, "junk", {}, { shop: 3 }];
  assert.deepEqual(fromDoc(doc).layers[0].also, [{ amenity: "marketplace" }]);
});

test("another concept or custom tags drop them; choosing groceries again brings them back", () => {
  const g = layerFor("groceries");
  setConcept(catalog, g, "shop/supermarket");
  assert.equal(g.also, undefined);
  setConcept(catalog, g, "x/groceries");
  assert.deepEqual(g.also[0], { amenity: "marketplace" });
  setCustomTags(g, { shop: "bakery" });
  assert.equal(g.also, undefined);
});

test("sharrows: shared lanes, on either side of the road or both", () => {
  const l = layerFor("sharrows");
  assert.equal(l.conceptId, "x/sharrows");
  const m = layerFilter(l);
  for (const k of ["cycleway", "cycleway:both", "cycleway:right", "cycleway:left"]) assert.ok(m({ highway: "residential", [k]: "shared_lane" }, "way"), k);
  assert.ok(!m({ highway: "residential", cycleway: "lane" }, "way"), "a painted lane isn't a sharrow");
  assert.equal(layerFor("shared lanes").conceptId, "x/sharrows");
});

test("coffee shops take in fast-food coffee chains (Dunkin': cuisine=donut;coffee_shop)", () => {
  const l = layerFor("coffee shops");
  assert.equal(l.conceptId, "x/cafes");
  const m = layerFilter(l);
  assert.ok(m({ amenity: "cafe", brand: "Starbucks" }, "node"));
  assert.ok(m({ amenity: "fast_food", brand: "Dunkin'", cuisine: "donut;coffee_shop" }, "node"));
  assert.ok(m({ amenity: "fast_food", cuisine: "coffee_shop" }, "node"));
  assert.ok(!m({ amenity: "fast_food", brand: "McDonald's", cuisine: "burger" }, "node"));
  assert.ok(!m({ amenity: "fast_food", cuisine: "coffee_shop_supplies" }, "node"), "a whole item of the list");
  assert.ok(!m({ amenity: "restaurant", cuisine: "coffee_shop" }, "node"));
});

test("pharmacies take in the chemist-tagged Walgreens and CVS, not Rossmann", () => {
  const l = layerFor("pharmacies");
  assert.equal(l.conceptId, "x/pharmacies");
  const m = layerFilter(inCountries(l));
  assert.ok(m({ amenity: "pharmacy" }, "node"));
  assert.ok(m({ shop: "chemist", brand: "Walgreens", "brand:wikidata": "Q1591889" }, "node"));
  assert.ok(m({ shop: "chemist", brand: "CVS Pharmacy", "brand:wikidata": "Q2078880" }, "node"));
  assert.ok(!m({ shop: "chemist", brand: "Rossmann", "brand:wikidata": "Q316004" }, "node"));
  assert.ok(!m({ shop: "chemist" }, "node"));
});

test("hardware stores take in DIY stores (Home Depot, Ace)", () => {
  for (const said of ["hardware stores", "hardware store", "home improvement stores"]) {
    const l = layerFor(said);
    assert.equal(l.conceptId, "x/hardware", said);
    const m = layerFilter(l);
    assert.ok(m({ shop: "hardware" }, "node"));
    assert.ok(m({ shop: "doityourself", brand: "The Home Depot" }, "way"));
    assert.ok(!m({ shop: "trade" }, "node"));
  }
});
