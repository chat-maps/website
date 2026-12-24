// The SQL page's addresses' osm and kind (#777, #906): the address tables' rows with the ids
// of the things each is, in an index whose index.json says addrids (and addrkinds: a row a
// thing, with its kind).
import test from "node:test";
import assert from "node:assert/strict";
import { textOf } from "../js/sql/tables.js";
import { blockRows, cellCorner, ADDR_OSM_FIELDS, ADDR_KIND_FIELDS, STREET_FIELDS } from "../js/goblin/names.js";

test("addresses' osm is its id as OSM has it (before #906, the first of its ids)", () => {
  assert.equal(textOf("addresses", "osm", "w1a"), "w46");
  assert.equal(textOf("addresses", "osm", "w1a;n9"), "w46");
  assert.equal(textOf("addresses", "osm", ""), null);
});

test("address rows a thing each (#906): its id and kind after the city", () => {
  const cell = "10/284/373", [cx, cy] = cellCorner(cell);
  const text = `0\t${cell}|35 dekay street\t\t\tKitchener\tw1a\tbuilding=house\t10\t20\n0\t${cell}|35 dekay street\t\t\tKitchener\tn9\tentrance=main\t11\t21`;
  const rows = blockRows(text, ADDR_KIND_FIELDS, "addrcell", "", ["number", "street", "city", "osm", "kind", "x", "y"], []);
  assert.deepEqual(rows.map((r) => [r.number, r.street, r.osm, r.kind, +r.x / 100 - cx]), [["35", "Dekay Street", "w1a", "building=house", 10], ["35", "Dekay Street", "n9", "entrance=main", 11]]);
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

test("an address row's kind as a number in index.json's addrkinds (#906); a rarer one as it is", () => {
  const cell = "10/284/373";
  const text = `0\t${cell}|35 dekay street\t\t\tKitchener\tw1a\t1\t10\t20\n0\t${cell}|35 dekay street\t\t\tKitchener\tn9\tentrance=main\t11\t21`;
  const rows = blockRows(text, ADDR_KIND_FIELDS, "addrcell", "", ["osm", "kind"], ["building=yes", "building=house"]);
  assert.deepEqual(rows.map((r) => [r.osm, r.kind]), [["w1a", "building=house"], ["n9", "entrance=main"]]);
});

test("osm_summary: a kind key's tag first, else a route master's route_master, as names' kind (#906)", async () => {
  const { osmSummary } = await import("../js/sql/tables.js");
  assert.equal(osmSummary(JSON.stringify({ type: "route_master", route_master: "bus", name: "iXpress" })), "route_master=bus");
  assert.equal(osmSummary(JSON.stringify({ route_master: "bus", amenity: "bus_station" })), "amenity=bus_station");
  assert.equal(osmSummary(JSON.stringify({ name: "x" })), null);
});
