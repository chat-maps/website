import { test } from "node:test";
import assert from "node:assert/strict";
import { shortName, shortNameLines } from "../tools/place-names.mjs";

test("shortName drops an administrative prefix", () => {
  assert.equal(shortName("Municipality of Jasper"), "Jasper");
  assert.equal(shortName("Rural Municipality of Stuartburn"), "Stuartburn");
  assert.equal(shortName("The District Council of Grant"), "Grant");
  assert.equal(shortName("Regional Municipality of Wood Buffalo"), "Wood Buffalo");
  assert.equal(shortName("Isle of Man"), null);
  assert.equal(shortName("Kitchener"), null);
});

test("shortNameLines adds the short name unless that region already has a place by it", () => {
  const line = (osm, name, context) => [osm, name, 9, context, "0,0,1,1", 10, 0].join("\t");
  const lines = [
    line("r1", "Municipality of Jasper", "Alberta, Canada"),
    line("r2", "Region of Waterloo", "Ontario, Canada"),
    line("r3", "Waterloo", "Ontario, Canada"),
    line("r4", "Town of Waterloo", "Quebec, Canada"),
  ];
  assert.deepEqual(shortNameLines(lines).map((l) => l.split("\t").slice(0, 2).join(" ")), ["r1 Jasper", "r4 Waterloo"]);
  // Running it again over its own output adds nothing.
  assert.deepEqual(shortNameLines([...lines, ...shortNameLines(lines)]), []);
});

test("shortNameLines gives a shared short name to the better known place", () => {
  const line = (osm, name, kind, q) => [osm, name, kind, "Alberta, Canada", "0,0,1,1", q, 0].join("\t");
  const lines = [line("r1", "County of Barrhead", 4, 10), line("r2", "Town of Barrhead", 9, 12)];
  for (const order of [lines, [...lines].reverse()]) {
    assert.deepEqual(shortNameLines(order).map((l) => l.split("\t")[0]), ["r2"]);
  }
});
