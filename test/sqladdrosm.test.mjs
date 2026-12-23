// The SQL page's addresses' osm and osm_all (#777): the address tables' rows with the ids of
// the things each is, in an index whose index.json says addrids.
import test from "node:test";
import assert from "node:assert/strict";
import { textOf } from "../js/sql/tables.js";
import { blockRows, cellCorner, ADDR_OSM_FIELDS, STREET_FIELDS, osmsOf } from "../js/goblin/names.js";

test("addresses' osm is its first id, osm_all all of them, as OSM has them", () => {
  assert.equal(textOf("addresses", "osm", "w1a;n9"), "w46");
  assert.equal(textOf("addresses", "osm_all", "w1a;n9"), '["w46","n9"]');
  assert.equal(textOf("addresses", "osm", ""), null);
  assert.deepEqual(osmsOf(""), []);
});

test("address rows with ids: the ids after the city; addrst's numbers each with theirs", () => {
  const cell = "10/284/373", [cx, cy] = cellCorner(cell);
  const text = `0\t${cell}|35 dekay street\t\t\tKitchener\tw1a;n9\t10\t20`;
  const [r] = blockRows(text, ADDR_OSM_FIELDS, "addrcell", "", ["number", "street", "city", "osm", "x", "y"], []);
  // (A names-6 block: whole 1e-5°, read as E7s, x 100.)
  assert.deepEqual([r.number, r.street, r.city, r.osm, +r.x / 100 - cx, +r.y / 100 - cy], ["35", "Dekay Street", "Kitchener", "w1a;n9", 10, 20]);
  const st = `0\t${cell}|dekay street\t\t1a\t35,10,20,w1a;n9 37,30,40,n4`;
  assert.deepEqual(blockRows(st, STREET_FIELDS, "addrst", "", ["number", "street", "x", "y", "osm"], []).map((r) => [r.number, r.osm, +r.x / 100 - cx]), [["35", "w1a;n9", 10], ["37", "n4", 30]]);
  // (Not asked for: as before, its points all the same.)
  assert.deepEqual(blockRows(st, STREET_FIELDS, "addrst", "", ["number", "x"], []).map((r) => [r.number, r.osm, +r.x / 100 - cx]), [["35", undefined, 10], ["37", undefined, 30]]);
});
