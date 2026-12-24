// The map's address search (#334): by the street's first letter in a box of a few cells (addrcell,
// each cell's), and in a bigger one by its first three (addrall, the planet's).
import test from "node:test";
import assert from "node:assert/strict";
import { nameSearch } from "../js/map/core/namesearch.js";

test("addressStart: a city's box by the street's first letter, a province's by its first three", () => {
  const s = nameSearch("https://x.test/names");
  const kitchener = [-80.56, 43.38, -80.38, 43.49], ontario = [-95.2, 41.7, -74.3, 56.9];
  assert.equal(s.addressStart("Dekay St", kitchener), "d");
  assert.equal(s.addressStart("Dekay St", ontario), "dek");
  assert.equal(s.addressStart("De", ontario), null);
  assert.equal(s.addressStart("", kitchener), null);
});
