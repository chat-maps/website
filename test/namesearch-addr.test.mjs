// The map's address search (#334), of an index from before its addresses were one table: by the street's first letter in a box of a few cells (addrcell,
// each cell's), and in a bigger one by its first three (addrall, the planet's).
import test from "node:test";
import assert from "node:assert/strict";
import { nameSearch } from "../js/map/core/namesearch.js";
import { streetStart } from "../js/map/core/pins.js";

test("addressStart: a city's box by the street's first letter, a province's by its first three", () => {
  const s = nameSearch("https://x.test/names");
  const kitchener = [-80.56, 43.38, -80.38, 43.49], ontario = [-95.2, 41.7, -74.3, 56.9];
  assert.equal(s.addressStart("Dekay St", kitchener), "d");
  assert.equal(s.addressStart("Dekay St", ontario), "dek");
  assert.equal(s.addressStart("De", ontario), null);
  assert.equal(s.addressStart("", kitchener), null);
});

test("streetStart: as much of a street as its name surely starts with", () => {
  for (const [said, start] of [
    ["rue de rivoli", "rue de rivoli"], ["De", "de"], ["Rue de l'Ég", "rue de leg"], ["king st n", "king"], ["King Street", "king"], ["king stre", "king stre"],
    ["St Clair", "s"], ["north shore", "n"], ["Central Spur Rd", "central spur"], ["Dekay St.", "dekay"], ["Fifth Avenue", "f"], ["Friedrichstraße 1", "friedrichstraße 1"], ["", ""],
  ]) assert.equal(streetStart(said), start, said);
});
