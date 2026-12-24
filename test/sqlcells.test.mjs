// The SQL page's result cells (js/sqlpage/cells.js): which link to openstreetmap.org.
import test from "node:test";
import assert from "node:assert/strict";
import { osmUrl } from "../js/sqlpage/cells.js";

test("a value shaped like an OSM id links to it, in any column; nothing else", () => {
  assert.equal(osmUrl("w45"), "https://www.openstreetmap.org/way/45");
  assert.equal(osmUrl("n12"), "https://www.openstreetmap.org/node/12");
  assert.equal(osmUrl("r3"), "https://www.openstreetmap.org/relation/3");
  for (const v of ["x45", "w", "w45a", " w45", "W45", 45, null]) assert.equal(osmUrl(v), null, String(v));
});
