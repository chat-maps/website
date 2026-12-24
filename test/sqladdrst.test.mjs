// The SQL page's addresses by street, no number (#574): read from the name index's street
// table (addrst), a row a street in a cell, spread into a row an address.
import test from "node:test";
import assert from "node:assert/strict";
import { TABLES } from "../js/sql/tables.js";
import { blockRows, cellCorner } from "../js/goblin/names.js";

const box = [-80.53, 43.46, -80.51, 43.48];

test("addresses: a street and no number reads addrst; with a number, or city, addrcell", () => {
  const street = [{ op: "eq", v: "Northlake Drive" }];
  assert.equal(TABLES.addresses.plan({ street }, box, null, ["number", "street"]).table, "addrst");
  assert.equal(TABLES.addresses.plan({ street }, box, null, ["number", "street"]).prefix, "northlake drive");
  assert.equal(TABLES.addresses.plan({ street }, box, null, ["number", "city"]).table, "addrcell");
  assert.equal(TABLES.addresses.plan({ street, number: [{ op: "eq", v: "35" }] }, box, null, []).table, "addrcell");
  assert.equal(TABLES.addresses.plan({}, box, null, []).table, "addrcell");
});

test("addrst's rows, spread: a row an address, its number, street and point", () => {
  const cell = "10/284/373", [cx, cy] = cellCorner(cell);
  // (A block's text: a row's shared start, its key's rest, then street (as written, if not
  // as its key says), town and numbers.)
  const text = [`0\t${cell}|dekay street\t\t1a\t35,10,20 37,30,40`, `${cell.length + 1}\tnorthlake drive\tNorthLake Drive\t1b\t2,0,0`].join("\n");
  const fields = ["street", "town", "numbers"];
  const rows = blockRows(text, fields, "addrst", "", ["number", "street", "town", "x", "y"], []);
  // (A names-6 block: whole 1e-5°, read as E7s, x 100.)
  assert.deepEqual(rows.map((r) => [r.number, r.street, r.town, +r.x / 100 - cx, +r.y / 100 - cy]), [["35", "Dekay Street", "1a", 10, 20], ["37", "Dekay Street", "1a", 30, 40], ["2", "NorthLake Drive", "1b", 0, 0]]);
  // (Without its numbers wanted, as before: a row a street.)
  assert.equal(blockRows(text, fields, "addrst", "", null, []).length, 2);
});

test("addresses: a street and no box or number says it needs a box", () => {
  const street = [{ op: "eq", v: "Northlake Drive" }];
  assert.match(TABLES.addresses.plan({ street }, null, null, []).error, /a street needs a box/);
  assert.match(TABLES.addresses.plan({ street: [{ op: "like", v: "northlake%" }] }, null, null, []).error, /a street needs a box/);
  // (Nothing at all: no plan, the table's needs as before.)
  assert.equal(TABLES.addresses.plan({}, null, null, []), null);
  // (A number, with or without the street: as before.)
  assert.equal(TABLES.addresses.plan({ street, number: [{ op: "eq", v: "35" }] }, null, null, []).table, "addrall");
});

test("addresses: in a box too big for its cells, a number and street read addrall; a number alone, an error", () => {
  const ontario = [-95.2, 41.7, -74.3, 56.9];
  const number = [{ op: "eq", v: "10" }], street = [{ op: "like", v: "Downing%" }];
  assert.equal(TABLES.addresses.plan({ number, street }, ontario, null, []).table, "addrall");
  assert.match(TABLES.addresses.plan({ number }, ontario, null, []).error, /a house number alone needs at most 64/);
});
