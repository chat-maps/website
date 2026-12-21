// The SQL page's result cells (js/sql/cells.js): which link to openstreetmap.org.
import test from "node:test";
import assert from "node:assert/strict";
import { osmUrl } from "../js/sql/cells.js";

test("osm, and a column ending in _osm, link an OSM id; nothing else", () => {
  assert.equal(osmUrl("osm", "w45"), "https://www.openstreetmap.org/way/45");
  assert.equal(osmUrl("way_osm", "n12"), "https://www.openstreetmap.org/node/12");
  assert.equal(osmUrl("other_OSM", "r3"), "https://www.openstreetmap.org/relation/3");
  assert.equal(osmUrl("cosm", "w45"), null);
  assert.equal(osmUrl("osm_id", "w45"), null);
  assert.equal(osmUrl("way_osm", "x45"), null);
  assert.equal(osmUrl("way_osm", 45), null);
});
