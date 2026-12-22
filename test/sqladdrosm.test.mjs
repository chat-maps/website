// The SQL page's addresses' osm and osm_all (#777): read from the address tables with ids
// (addr_osm, addrall_osm, addrcell_osm, addrst_osm), only when a query uses them.
import test from "node:test";
import assert from "node:assert/strict";
import { TABLES, textOf } from "../js/sql/tables.js";
import { blockRows, cellCorner, ADDR_OSM_FIELDS, STREET_FIELDS, osmsOf, plainTable } from "../js/goblin/names.js";

const box = [-80.53, 43.46, -80.51, 43.48], n35 = [{ op: "eq", v: "35" }], street = [{ op: "eq", v: "Northlake Drive" }];

test("addresses: osm or osm_all used reads the table with ids; otherwise the one without", () => {
  for (const [c, bbox, plain] of [[{ number: n35 }, box, "addrcell"], [{ number: n35 }, null, "addrall"], [{ street }, box, "addrst"], [{}, box, "addrcell"]]) {
    assert.equal(TABLES.addresses.plan(c, bbox, null, ["number", "street"]).table, plain);
    assert.equal(TABLES.addresses.plan(c, bbox, null, ["number", "osm"]).table, `${plain}_osm`);
    assert.equal(TABLES.addresses.plan(c, bbox, null, ["osm_all"]).table, `${plain}_osm`);
  }
  // (An error is still one.)
  assert.match(TABLES.addresses.plan({ street }, null, null, ["osm"]).error, /a street needs a box/);
  assert.equal(plainTable("addrcell_osm"), "addrcell");
});

test("addresses' osm is its first id, osm_all all of them, as OSM has them", () => {
  assert.equal(textOf("addresses", "osm", "w1a;n9"), "w46");
  assert.equal(textOf("addresses", "osm_all", "w1a;n9"), '["w46","n9"]');
  assert.equal(textOf("addresses", "osm", ""), null);
  assert.deepEqual(osmsOf(""), []);
});

test("the tables with ids' rows: as the ones without, with the ids after the city", () => {
  const cell = "10/284/373", [cx, cy] = cellCorner(cell);
  const text = `0\t${cell}|35 dekay street\t\t\tKitchener\tw1a;n9\t10\t20`;
  const [r] = blockRows(text, ADDR_OSM_FIELDS, "addrcell_osm", "", ["number", "street", "city", "osm", "x", "y"], []);
  assert.deepEqual([r.number, r.street, r.city, r.osm, +r.x - cx, +r.y - cy], ["35", "Dekay Street", "Kitchener", "w1a;n9", 10, 20]);
  // (addrst_osm's numbers, each with its ids.)
  const st = blockRows(`0\t${cell}|dekay street\t\t1a\t35,10,20,w1a;n9 37,30,40,n4`, STREET_FIELDS, "addrst_osm", "", ["number", "street", "x", "y", "osm"], []);
  assert.deepEqual(st.map((r) => [r.number, r.osm, +r.x - cx]), [["35", "w1a;n9", 10], ["37", "n4", 30]]);
});
