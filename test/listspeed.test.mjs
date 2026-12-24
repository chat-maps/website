// A layer of tens of thousands of things (Waterloo's buildings) opens its list
// without seconds of work (issue #174): each thing's kind looked up through an
// index of the catalog, and the names sorted by collators made once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { kindOf } from "../js/map/core/featureinfo.js";
import { sortItems } from "../js/map/core/layerbar.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

// kindOf as it was: every concept tried.
function everyConcept(props) {
  let best = null, bestScore = 0;
  for (const c of catalog.concepts) {
    const entries = Object.entries(c.tags);
    if (!entries.length) continue;
    let n = 0;
    for (const [k, v] of entries) {
      const have = props[k];
      if (have === undefined) { n = -1; break; }
      if (v === "*") continue;
      if (Array.isArray(v) ? !v.includes(have) : String(v) !== String(have)) { n = -1; break; }
      n++;
    }
    if (n <= 0) continue;
    const score = n * 2 + (c.id.startsWith("x/") ? 0 : 1);
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return best?.name || null;
}

test("a thing's kind is the same as by trying every concept", () => {
  // Each concept's own tags, with another's mixed in, and some extras.
  const cs = catalog.concepts;
  for (let i = 0; i < cs.length; i++) {
    const own = Object.fromEntries(Object.entries(cs[i].tags).map(([k, v]) => [k, v === "*" ? "yes" : Array.isArray(v) ? v[0] : v]));
    const other = Object.fromEntries(Object.entries(cs[(i * 7919) % cs.length].tags).map(([k, v]) => [k, v === "*" ? "yes" : Array.isArray(v) ? v.at(-1) : v]));
    for (const props of [own, { ...other, ...own }, { ...own, building: "yes", "addr:street": "King Street" }]) assert.equal(kindOf(catalog, props), everyConcept(props), JSON.stringify(props));
  }
  assert.equal(kindOf(catalog, {}), null);
  assert.equal(kindOf(null, { shop: "bakery" }), null);
});

test("the kinds of a city's buildings are found quickly", () => {
  const kinds = ["house", "detached", "yes", "apartments", "garage", "commercial", "school"];
  const t0 = performance.now();
  for (let i = 0; i < 37000; i++) kindOf(catalog, { building: kinds[i % kinds.length], "addr:housenumber": String(i), "addr:street": "King Street", "building:levels": "2" });
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`); // about 2 s trying every concept; ~0.15 s here, more on CI
});

test("a city's buildings are sorted by name quickly, as localeCompare would", () => {
  const items = Array.from({ length: 37000 }, (_, i) => ({ name: `${(i * 7919) % 900} ${["King", "The Queen", "Weber", "Erb"][i % 4]} Street`, facts: [] }));
  const t0 = performance.now();
  const sorted = sortItems(items, "name");
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`); // about 1.6 s by localeCompare
  const strip = (s) => s.replace(/^the\s+/i, "");
  for (let i = 1; i < 2000; i++) assert.ok(strip(sorted[i - 1].name).localeCompare(strip(sorted[i].name), undefined, { numeric: true, sensitivity: "base" }) <= 0);
});
